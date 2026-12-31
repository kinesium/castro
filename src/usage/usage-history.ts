// The usage history (the spec's "Usage"): what every session used of each model, a row a day, counted from pi's session
// files (src/usage/usage-count.ts) into ~/.castro/usage/history.db. It is a database of its own beside the session
// index, since it outlives what it was read from: what a deleted session used stays in it. So a change to its shape has
// to carry over what is there, unlike the index, which is just read again.
import { mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { Tokens, Used } from "./usage-entries.ts";

/** How long a write waits for another process's to end, as two agents may count at once. */
const BUSY_TIMEOUT_MS = 30_000;

export function usageHistoryFile(home: string = homedir()): string {
	return join(home, ".castro", "usage", "history.db");
}

/** Where the count of a session stands as its file was last read, for the entries still to come. */
export interface CountState {
	/** When the session began; entries from before are copies of the session it was forked from, counted there. */
	started?: number;
	/** The task the session is at. */
	task?: string;
	/** The model that answered last. */
	last?: Pick<Used, "provider" | "model">;
}

/** How far a session file is counted. */
export interface CountedFile {
	size: number;
	mtime: number;
	project?: string;
	state: CountState;
}

/** What was used on a day, of a model, for a project and its task, by sessions together. */
export interface UsageRow extends Tokens {
	/** As 2026-12-31, by the clock of this Mac. */
	day: string;
	/** The project's folder under ~/.castro/projects. */
	project?: string;
	task?: string;
	provider: string;
	model: string;
	requests: number;
	cost: number;
}

/** A day by this Mac's clock, as rows name it. */
export function dayOf(time: number | Date): string {
	const date = new Date(time);
	const two = (part: number) => String(part).padStart(2, "0");
	return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

const SCHEMA = `
	CREATE TABLE IF NOT EXISTS files (
		num INTEGER PRIMARY KEY,
		file TEXT NOT NULL UNIQUE,
		size INTEGER NOT NULL,
		mtime INTEGER NOT NULL,
		project TEXT,
		state TEXT NOT NULL
	);
	CREATE TABLE IF NOT EXISTS usage (
		file INTEGER NOT NULL,
		day TEXT NOT NULL,
		task TEXT NOT NULL,
		provider TEXT NOT NULL,
		model TEXT NOT NULL,
		requests INTEGER NOT NULL,
		input INTEGER NOT NULL,
		output INTEGER NOT NULL,
		cache_read INTEGER NOT NULL,
		cache_write INTEGER NOT NULL,
		cost REAL NOT NULL,
		PRIMARY KEY (file, day, task, provider, model)
	) WITHOUT ROWID;
	CREATE INDEX IF NOT EXISTS usage_by_day ON usage (day);
`;

export class UsageHistory {
	readonly #db: DatabaseSync;
	readonly #counted: StatementSync;
	readonly #save: StatementSync;
	readonly #drop: StatementSync;
	readonly #add: StatementSync;
	readonly #since: StatementSync;
	readonly #costOf: StatementSync;

	constructor(home: string = homedir()) {
		const file = usageHistoryFile(home);
		mkdirSync(dirname(file), { recursive: true });
		this.#db = new DatabaseSync(file);
		this.#db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
		this.#db.exec("PRAGMA journal_mode = WAL");
		this.#db.exec("PRAGMA synchronous = NORMAL");
		this.#db.exec(SCHEMA);
		this.#counted = this.#db.prepare("SELECT size, mtime, project, state FROM files WHERE file = ?");
		this.#save = this.#db.prepare(
			`INSERT INTO files (file, size, mtime, project, state) VALUES (:file, :size, :mtime, :project, :state)
			 ON CONFLICT (file) DO UPDATE SET size = :size, mtime = :mtime, project = :project, state = :state
			 RETURNING num`,
		);
		this.#drop = this.#db.prepare("DELETE FROM usage WHERE file = ?");
		this.#add = this.#db.prepare(
			`INSERT INTO usage (file, day, task, provider, model, requests, input, output, cache_read, cache_write, cost)
			 VALUES (:file, :day, :task, :provider, :model, 1, :input, :output, :cacheRead, :cacheWrite, :cost)
			 ON CONFLICT DO UPDATE SET requests = requests + 1, input = input + :input, output = output + :output,
			 cache_read = cache_read + :cacheRead, cache_write = cache_write + :cacheWrite, cost = cost + :cost`,
		);
		this.#since = this.#db.prepare(
			`SELECT u.day, f.project, u.task, u.provider, u.model, sum(u.requests) AS requests, sum(u.input) AS input,
			 sum(u.output) AS output, sum(u.cache_read) AS cacheRead, sum(u.cache_write) AS cacheWrite, sum(u.cost) AS cost
			 FROM usage u JOIN files f ON f.num = u.file WHERE u.day >= ?
			 GROUP BY u.day, f.project, u.task, u.provider, u.model ORDER BY u.day`,
		);
		this.#costOf = this.#db.prepare(
			`SELECT u.provider, sum(u.cost) AS cost FROM usage u JOIN files f ON f.num = u.file
			 WHERE f.project = ? AND u.task = ? GROUP BY u.provider`,
		);
	}

	close(): void {
		this.#db.close();
	}

	counted(file: string): CountedFile | undefined {
		const row = this.#counted.get(file) as
			| { size: number; mtime: number; project: string | null; state: string }
			| undefined;
		if (!row) return undefined;
		const { size, mtime, project, state } = row;
		return { size, mtime, ...(project ? { project } : {}), state: JSON.parse(state) as CountState };
	}

	/**
	 * Adds what was read of a file, with the task each request was for, unless another process counted it meanwhile:
	 * `base` is how far it was counted as this reading began, or undefined if it was not. A file read from its start
	 * again counts anew.
	 */
	add(
		file: string,
		counted: CountedFile,
		used: readonly (Used & { task?: string })[],
		{ base, fresh }: { base: number | undefined; fresh: boolean },
	): boolean {
		this.#db.exec("BEGIN IMMEDIATE");
		try {
			if (this.counted(file)?.size !== base) {
				this.#db.exec("ROLLBACK");
				return false;
			}
			const { size, mtime, project, state } = counted;
			const saved = { file, size, mtime, project: project ?? null, state: JSON.stringify(state) };
			const { num } = this.#save.get(saved) as { num: number };
			if (fresh) this.#drop.run(num);
			for (const { time, task, ...one } of used)
				this.#add.run({ ...one, file: num, day: dayOf(time), task: task ?? "" });
			this.#db.exec("COMMIT");
			return true;
		} catch (error) {
			if (this.#db.isTransaction) this.#db.exec("ROLLBACK");
			throw error;
		}
	}

	/** What a task of a project has cost by now, by the providers' ids. */
	costOf(project: string, task: string): { provider: string; cost: number }[] {
		return this.#costOf.all(project, task) as { provider: string; cost: number }[];
	}

	/** What was used from a day on. */
	since(day: string): UsageRow[] {
		const rows = this.#since.all(day) as unknown as (UsageRow & { project: string | null; task: string })[];
		return rows.map(({ project, task, ...row }) => ({
			...row,
			...(project ? { project } : {}),
			...(task ? { task } : {}),
		}));
	}
}
