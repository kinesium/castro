// Counts what sessions used into the usage history, from what their files gained since they were last counted. It reads
// only the lines that may tell of usage, which their start says, and runs when somebody wants to know, off the agent's
// main thread (src/history/scan-in-background.ts), and before an old session's file is deleted. It imports nothing of
// pi's.
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { TASK_ENTRY } from "../history/entries.ts";
import { isObject, timeOf } from "../history/session-facts.ts";
import { readLines } from "../history/session-files.ts";
import { log } from "../log.ts";
import { projectOfFolder } from "../workspace.ts";
import { type Used, usedBy } from "./usage-entries.ts";
import { type CountState, UsageHistory } from "./usage-history.ts";

/** What of a line's start says which entry it is, as pi writes the message's role right after its type and ids. */
const HEAD_BYTES = 300;
const TELLS = new RegExp(
	`"type":"(session|usage|compaction|branch_summary)"|"role":"assistant"|"customType":"${TASK_ENTRY}"`,
);

export interface CountOptions {
	home?: string;
	/** The session files to count. */
	files: readonly string[];
	/** The project folder of a session's working folder; by default its workspace's. */
	projectOf?: (cwd: string) => string;
}

/** Counts what one session file gained. */
async function countSession(history: UsageHistory, file: string, projectOf: (cwd: string) => string): Promise<void> {
	const { size, mtimeMs } = statSync(file);
	const mtime = Math.floor(mtimeMs);
	const known = history.counted(file);
	if (known?.size === size && known.mtime === mtime) return;
	// One that shrank, or changed without growing, was written again.
	const fresh = !known || size <= known.size;
	const from = fresh ? 0 : known.size;
	const state: CountState = fresh ? {} : { ...known.state };
	const used: (Used & { task?: string })[] = [];
	let project = fresh ? undefined : known.project;
	const read = (line: Buffer) => {
		if (!TELLS.test(line.subarray(0, HEAD_BYTES).toString("latin1"))) return;
		let entry: unknown;
		try {
			entry = JSON.parse(line.toString("utf8"));
		} catch {
			return;
		}
		if (!isObject(entry)) return;
		if (entry.type === "session") {
			state.started = timeOf(entry.timestamp);
			if (typeof entry.cwd === "string") project = projectOf(entry.cwd);
			return;
		}
		if (entry.type === "custom") {
			const data = isObject(entry.data) ? entry.data : {};
			// Before kalfa kept the tasks, each had a name beside its id.
			const task = [data.name, data.id].find((name) => typeof name === "string" && name);
			if (task) state.task = task as string;
			else delete state.task;
			return;
		}
		const one = usedBy(entry, state.last);
		if (!one) return;
		state.last = { provider: one.provider, model: one.model };
		if (one.time < (state.started ?? 0)) return;
		used.push({ ...one, ...(state.task ? { task: state.task } : {}) });
	};
	const consumed = await readLines(file, from, size, {
		passOver: (head) => !TELLS.test(head.subarray(0, HEAD_BYTES).toString("latin1")),
		line: read,
	});
	const counted = { size: from + consumed, mtime, ...(project ? { project } : {}), state };
	history.add(file, counted, used, { base: known?.size, fresh });
}

/** Counts what session files gained; one it cannot read is left for the next time. */
export async function countUsage({
	home = homedir(),
	files,
	projectOf = (cwd) => projectOfFolder(cwd, home),
}: CountOptions): Promise<void> {
	const projects = new Map<string, string>();
	const project = (cwd: string) => {
		const known = projects.get(cwd) ?? projectOf(cwd);
		projects.set(cwd, known);
		return known;
	};
	const history = new UsageHistory(home);
	try {
		for (const file of files) {
			try {
				await countSession(history, file, project);
			} catch (error) {
				log("usage", `could not count what ${file} used: ${(error as Error).message}`, home);
			}
		}
	} finally {
		history.close();
	}
}
