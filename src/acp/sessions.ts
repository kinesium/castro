// The sessions an ACP client lists and opens. A session that handed off and the one that continues it are one to the
// client, whose thread goes on through handoffs: it goes by the id of the first, and opens the latest. They come from
// Castro's session index, so listing them loads nothing of pi's.
import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SessionInfo } from "@agentclientprotocol/sdk";
import { HANDOFF_MESSAGE } from "../history/entries.ts";
import { scanInBackground } from "../history/scan-in-background.ts";
import { isObject, type Json, titleOf } from "../history/session-facts.ts";
import { type IndexedSession, SessionIndex } from "../history/session-index.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";

/** A session with those that continue it, the first one first. */
export type Chain = [IndexedSession, ...IndexedSession[]];

const PAGE = 100;

/**
 * Puts sessions together with those they continue: a session continues the one its file names as its parent when it
 * starts with that one's handoff, which one forked from a session does not.
 */
export function sessionChains(sessions: readonly IndexedSession[]): Chain[] {
	const byFile = new Map(sessions.map((session) => [session.file, session]));
	/** The session each is continued by: the one worked in last, should there be several. */
	const continuedBy = new Map<string, IndexedSession>();
	for (const session of [...sessions].sort((a, b) => a.active - b.active)) {
		const before = session.digest.parent === undefined ? undefined : byFile.get(session.digest.parent);
		if (before && before.id === session.digest.from) continuedBy.set(before.file, session);
	}
	const continued = new Set([...continuedBy.values()].map((session) => session.file));
	return sessions
		.filter((session) => !continued.has(session.file))
		.map((first) => {
			const chain: Chain = [first];
			for (let next = continuedBy.get(first.file); next; next = continuedBy.get(next.file)) chain.push(next);
			return chain;
		});
}

const latestOf = (chain: Chain) => chain.at(-1) as IndexedSession;

function realPath(path: string): string {
	try {
		return realpathSync(path);
	} catch {
		return path;
	}
}

/** A page of the sessions, the latest worked in first, and what the client asks for the next one with. */
export function sessionPage(
	chains: readonly Chain[],
	{ cwd, cursor }: { cwd?: string | null; cursor?: string | null },
): { sessions: SessionInfo[]; nextCursor?: string } {
	const after = cursor ? Number(cursor) : undefined;
	if (Number.isNaN(after)) throw new Error("The cursor is none of Castro's");
	// pi records a folder by its real path, whatever links the client came by.
	const folders = cwd ? [cwd, realPath(cwd)] : undefined;
	const listed = chains
		.filter((chain) => {
			const { digest } = latestOf(chain);
			// One without a title was opened and left, with nothing said.
			return titleOf(digest) && (!folders || folders.includes(digest.cwd ?? ""));
		})
		.sort((a, b) => latestOf(b).active - latestOf(a).active)
		.filter((chain) => after === undefined || latestOf(chain).active < after);
	const page = listed.slice(0, PAGE);
	const last = page.at(-1);
	return {
		sessions: page.map((chain) => {
			const { active, digest } = latestOf(chain);
			return {
				sessionId: chain[0].id,
				cwd: digest.cwd ?? homedir(),
				title: titleOf(digest) ?? null,
				updatedAt: new Date(active).toISOString(),
			};
		}),
		...(last && listed.length > page.length ? { nextCursor: String(latestOf(last).active) } : {}),
	};
}

/** Every session with those that continue it, once the index is up to date with the session files. */
export async function readChains(home: string = homedir()): Promise<Chain[]> {
	await scanInBackground(home, join(castroAgentDir(home), "sessions"));
	const index = SessionIndex.open(home);
	try {
		return sessionChains(index.all());
	} finally {
		index.close();
	}
}

/** The chain with a session, by the id of any in it. */
export function chainWith(chains: readonly Chain[], id: string): Chain | undefined {
	return chains.find((chain) => chain.some((session) => session.id === id));
}

function messageAt(entries: readonly Json[], at: number): Json | undefined {
	const entry = entries[at];
	return entry?.type === "message" && isObject(entry.message) ? entry.message : undefined;
}

/** Whether a message is the copy a handoff makes of the agent's last answer, which counts no tokens. */
function isCopiedAnswer(message: Json | undefined): boolean {
	return message?.role === "assistant" && isObject(message.usage) && message.usage.totalTokens === 0;
}

/** Leaves out the last exchange a continued session starts with, which the session before it shows. */
function withoutCopies(entries: Json[]): Json[] {
	const handoff = entries.findIndex((entry) => entry.type === "custom_message" && entry.customType === HANDOFF_MESSAGE);
	if (handoff === -1) return entries;
	const next = handoff + 1;
	const copies = isCopiedAnswer(messageAt(entries, next))
		? 1
		: messageAt(entries, next)?.role === "user" && isCopiedAnswer(messageAt(entries, next + 1))
			? 2
			: 0;
	return entries.toSpliced(next, copies);
}

/** The entries of a session file that lead to where the session is, as those of a branch left are no part of it. */
export function entriesOf(file: string): Json[] {
	const entries = readFileSync(file, "utf8")
		.split("\n")
		.flatMap((line): Json[] => {
			try {
				const entry = JSON.parse(line) as unknown;
				return isObject(entry) && entry.type !== "session" ? [entry] : [];
			} catch {
				return [];
			}
		});
	// A file from before pi kept branches is one path.
	if (entries.at(-1)?.id === undefined) return entries;
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const path: Json[] = [];
	for (let entry = entries.at(-1); entry; entry = byId.get(entry.parentId)) {
		path.push(entry);
		// Each entry once, however a damaged file links them.
		byId.delete(entry.id);
	}
	return withoutCopies(path.reverse());
}
