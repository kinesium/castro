// Follows kalfa's own folders (ADR-0031), so what Castro shows of tasks and notes is right whoever changed them: this
// agent, another session, or another harness.
import { existsSync, type FSWatcher, watch } from "node:fs";
import { homedir } from "node:os";
import { kalfaJson } from "../kalfa/program.ts";
import { log } from "../log.ts";

/** Lets a write of kalfa, which changes several files, count once. */
const SETTLE_MS = 150;
/** How often it looks for what is not there yet, as all of it is before kalfa's first write on a Mac. */
const MISSING_MS = 1000;

let folders: Promise<string[]> | undefined;

/** What to follow, which kalfa says and which stays for as long as Castro runs. */
function watched(): Promise<string[]> {
	folders ??= kalfaJson<{ watch?: string[] }>(["setup", "doctor"], { cwd: homedir() })
		.then((answer) => answer.watch ?? [])
		.catch((error: Error) => {
			log("kalfa", `what to watch is not known: ${error.message}`);
			folders = undefined;
			return [];
		});
	return folders;
}

/** Calls back once kalfa's files changed; returns how to stop. */
export function watchKalfa(changed: () => void): () => void {
	const watchers: FSWatcher[] = [];
	let timer: NodeJS.Timeout | undefined;
	let looking: NodeJS.Timeout | undefined;
	let isStopped = false;
	const settled = () => {
		clearTimeout(timer);
		timer = setTimeout(changed, SETTLE_MS);
		timer.unref();
	};
	const follow = (path: string) => {
		try {
			// Not of git's own files, which change with each write too.
			const watcher = watch(path, { persistent: false, recursive: true }, (_event, file) => {
				if (!file?.startsWith(".git")) settled();
			});
			watcher.on("error", () => watcher.close());
			watchers.push(watcher);
		} catch {}
	};
	void watched().then((paths) => {
		if (isStopped) return;
		for (const path of paths.filter(existsSync)) follow(path);
		let missing = paths.filter((path) => !existsSync(path));
		if (missing.length === 0) return;
		looking = setInterval(() => {
			const come = missing.filter(existsSync);
			if (come.length === 0) return;
			for (const path of come) follow(path);
			missing = missing.filter((path) => !come.includes(path));
			if (missing.length === 0) clearInterval(looking);
			settled();
		}, MISSING_MS);
		looking.unref();
	});
	return () => {
		isStopped = true;
		clearTimeout(timer);
		clearInterval(looking);
		for (const watcher of watchers) watcher.close();
	};
}
