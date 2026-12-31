// Reads pi's session files on a worker thread, from the entry the build emits beside pi's bundle, so the agent's
// terminal never stalls on it, as the first time it reads every file: for the session index, or to count what they used.
// Code run from Castro's source, as unit tests are, has no such entry, and reads on its own thread, giving the event
// loop a turn every few megabytes.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { log } from "../log.ts";
import { type HistorySettings, readSettings } from "../settings.ts";
import { thisPackageDir } from "../setup/castro-package.ts";
import { workOnSessions } from "./session-work.ts";

/** What a worker does with the session files: bring the session index up to date, or count what they used. */
export interface SessionWork {
	does: "scan" | "count";
	home: string;
	sessionsDir: string;
	history: HistorySettings;
}

/** The worker's entry in the built package, as build/castro-build-hooks.ts names it. */
export const SCAN_WORKER_ENTRY = "castro-session-scan";
/** At most how much memory the worker may take, which no session file comes near. */
const WORKER_HEAP_MB = 256;

function workerFile(): string | undefined {
	try {
		const file = join(thisPackageDir(), "pi", "dist", "bundle", `${SCAN_WORKER_ENTRY}.js`);
		return existsSync(file) ? file : undefined;
	} catch {
		return undefined;
	}
}

/** One of each at a time in a process; another asked for meanwhile shares it. */
const running = new Map<SessionWork["does"], Promise<void>>();

function inBackground(does: SessionWork["does"], home: string, sessionsDir: string): Promise<void> {
	const known = running.get(does);
	if (known) return known;
	// Read as each starts, so a change to how long sessions are kept holds from the next search on.
	const work = { does, home, sessionsDir, history: readSettings(home).settings.history };
	const file = workerFile();
	const done = (file ? inWorker(file, work) : workOnSessions(work))
		.catch((error: Error) => log("history", `reading the session files failed: ${error.message}`, home))
		.finally(() => running.delete(does));
	running.set(does, done);
	return done;
}

/** Brings the session index up to date; a failure is logged. */
export const scanInBackground = (home: string, sessionsDir: string) => inBackground("scan", home, sessionsDir);

/** Brings the usage history up to date; a failure is logged. */
export const countInBackground = (home: string, sessionsDir: string) => inBackground("count", home, sessionsDir);

function inWorker(file: string, work: SessionWork): Promise<void> {
	return new Promise((resolve, reject) => {
		const worker = new Worker(file, {
			workerData: work,
			stdout: true,
			stderr: true,
			resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
		});
		// It keeps a script's castro -p running until it ends, as the run waits on its briefing; an agent that quits
		// meanwhile exits, and the next one goes on from where this one stopped.
		worker.stdout.resume();
		worker.stderr
			.setEncoding("utf8")
			.on("data", (data: string) => log("history", `the worker wrote: ${data.trim()}`, work.home));
		worker.on("error", reject);
		worker.on("exit", () => resolve());
	});
}
