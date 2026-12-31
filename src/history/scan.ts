// Brings the session index up to date with pi's session files (the spec's "Tasks and sessions" and "Session history"):
// each file is read from where the last scan stopped, line by line, so a scan reads only what the files gained and never
// holds a whole file; the first one reads them all. Each line adds to its session's digest and, for a session active in
// the months the history index keeps, its words to the index; a session past them has its words dropped, and one that
// comes back into them is read again from its start. When you set how long session files are kept, it deletes older
// ones first, with their handoffs, once what they used is counted. It runs off the agent's main thread (src/history/scan-in-background.ts), and imports
// nothing of pi's.
import { rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { handoffFile } from "../handoffs/handoff-file.ts";
import { log } from "../log.ts";
import { openSessions } from "../sessions/open-sessions.ts";
import { DEFAULT_SETTINGS, type HistorySettings } from "../settings.ts";
import { countUsage } from "../usage/usage-count.ts";
import { projectOfFolder, whereItIsNow } from "../workspace.ts";
import { searchableText, UNSEARCHED_OUTPUT } from "./messages.ts";
import { didSomething, emptyDigest, readEntry, type SessionDigest, timeOf } from "./session-facts.ts";
import { HEAD_BYTES, readLines, sessionFiles } from "./session-files.ts";
import { type EntryWords, SessionIndex } from "./session-index.ts";

export interface ScanResult {
	files: number;
	/** The files that gained something since the last scan. */
	read: number;
	bytes: number;
	/** The session files deleted as older than you keep them. */
	deleted: number;
	ms: number;
}

export interface ScanOptions {
	home?: string;
	/** pi's session folder, holding one folder of session files per working folder. */
	sessionsDir: string;
	/** The project folder of a session's working folder; by default its workspace's. */
	projectOf?: (cwd: string) => string;
	/** How many months the history index keeps, and how long session files are kept. */
	history?: HistorySettings;
	/** The session files open in an agent, which are never deleted; by default those of the open sessions' records. */
	openFiles?: () => ReadonlySet<string>;
	now?: number;
}

/** The time so many months before another. */
export function monthsBefore(time: number, months: number): number {
	const date = new Date(time);
	date.setMonth(date.getMonth() - months);
	return date.getTime();
}

/**
 * Whether a long line may matter: a tool's result when it ends a command the session waits on, or when its words are
 * searched, as every tool's are but read's and history's; a prompt while the session has no title, or when its words
 * are searched. Its start says which, since pi writes the message's role first.
 */
function mayMatter(bytes: Buffer, digest: SessionDigest, words: boolean): boolean {
	const head = bytes.subarray(0, HEAD_BYTES).toString("utf8");
	const role = /"role":"(\w+)"/.exec(head)?.[1];
	if (role === "toolResult") {
		const id = /"toolCallId":"([^"]+)"/.exec(head)?.[1];
		if (id !== undefined && id in digest.pending) return true;
		const tool = /"toolName":"([^"]+)"/.exec(head)?.[1];
		return words && (tool === undefined || !UNSEARCHED_OUTPUT.has(tool));
	}
	if (role === "user") return words || digest.prompt === undefined;
	return true;
}

/** The files of the open sessions, which a scan never deletes. */
function openSessionFiles(home: string): Set<string> {
	return new Set(openSessions(home).flatMap((record) => (record.session.file ? [record.session.file] : [])));
}

/** Brings the index up to date with every session file; a file it cannot read is left for the next scan. */
export async function scanSessions({
	home = homedir(),
	sessionsDir,
	projectOf = (cwd) => projectOfFolder(cwd, home),
	history = DEFAULT_SETTINGS.history,
	openFiles = () => openSessionFiles(home),
	now = Date.now(),
}: ScanOptions): Promise<ScanResult> {
	const started = performance.now();
	const result: ScanResult = { files: 0, read: 0, bytes: 0, deleted: 0, ms: 0 };
	const projects = new Map<string, string>();
	const wordsSince = monthsBefore(now, history.indexMonths);
	const deleteBefore =
		history.deleteSessionsAfterMonths === undefined ? undefined : monthsBefore(now, history.deleteSessionsAfterMonths);
	let open: ReadonlySet<string> | undefined;
	const index = SessionIndex.open(home);
	try {
		const files = sessionFiles(sessionsDir);
		index.forgetAllBut(new Set(files));
		index.followProjects(whereItIsNow);
		for (const file of files) {
			result.files++;
			try {
				const { size, mtimeMs } = statSync(file);
				const mtime = Math.floor(mtimeMs);
				const known = index.known(file);
				if (deleteBefore !== undefined && mtime < deleteBefore && known?.project && known.digest.id) {
					open ??= openFiles();
					if (!open.has(file)) {
						await countUsage({ home, files: [file], projectOf });
						rmSync(file, { force: true });
						rmSync(handoffFile(known.project, known.digest.id), { force: true });
						index.forget(file);
						result.deleted++;
						continue;
					}
				}
				const words = mtime >= wordsSince;
				const unchanged = known !== undefined && known.size === size && known.mtime === mtime;
				if (unchanged && known.words === words) continue;
				if (unchanged && known.words) {
					index.dropWords(file);
					continue;
				}
				// A file that shrank, or changed without growing, was written again, as pi does when it migrates one; a
				// session back in the months the history index keeps is read again for its words.
				const fresh =
					!known || size < known.size || (size === known.size && mtime !== known.mtime) || (words && !known.words);
				const from = fresh ? 0 : known.size;
				const digest = fresh ? emptyDigest() : known.digest;
				const entries: EntryWords[] = [];
				const consumed = await readLines(file, from, size, {
					passOver: (head) => !mayMatter(head, digest, words),
					line: (bytes, at) => {
						let entry: unknown;
						try {
							entry = JSON.parse(bytes.toString("utf8"));
						} catch {
							return;
						}
						readEntry(digest, entry);
						if (!words) return;
						const text = searchableText(entry);
						if (!text) return;
						const { id, timestamp } = entry as { id?: unknown; timestamp?: unknown };
						entries.push({
							...(typeof id === "string" ? { entry: id } : {}),
							offset: at,
							length: bytes.length,
							time: timeOf(timestamp) ?? mtime,
							text,
						});
					},
				});
				result.read++;
				result.bytes += consumed;
				let project = fresh ? undefined : known?.project;
				if (project === undefined && digest.cwd) {
					const cwd = digest.cwd;
					project = projects.get(cwd) ?? projectOf(cwd);
					projects.set(cwd, project);
				}
				index.save(
					{ file, size: from + consumed, mtime, project, digest, something: didSomething(digest), words },
					known?.size,
					{ fresh, entries },
				);
			} catch (error) {
				log("history", `could not index ${file}: ${(error as Error).message}`, home);
			}
		}
	} finally {
		index.close();
	}
	if (result.deleted > 0) {
		log(
			"history",
			`deleted ${result.deleted} session files older than ${history.deleteSessionsAfterMonths} months, with their handoffs`,
			home,
		);
	}
	result.ms = Math.round(performance.now() - started);
	return result;
}
