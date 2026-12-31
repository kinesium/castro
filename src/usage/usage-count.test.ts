import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { TASK_ENTRY } from "../history/entries.ts";
import { scanSessions } from "../history/scan.ts";
import { countUsage } from "./usage-count.ts";
import { dayOf, UsageHistory } from "./usage-history.ts";

const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).toISOString();
const line = (entry: object) => `${JSON.stringify(entry)}\n`;
const header = (day: number, cwd = "/w/shop") => line({ type: "session", id: "s", cwd, timestamp: at(day) });
const usage = (output: number, cost: number) => ({
	input: 10,
	output,
	cacheRead: 100,
	cacheWrite: 1,
	totalTokens: 111 + output,
	cost: { total: cost },
});
const answer = (day: number, output: number, cost: number, model = "opus", provider = "anthropic") =>
	line({
		type: "message",
		id: "a",
		parentId: null,
		timestamp: at(day),
		message: {
			role: "assistant",
			content: [{ type: "text", text: "ok" }],
			provider,
			model,
			usage: usage(output, cost),
		},
	});
const task = (data: object) => line({ type: "custom", customType: TASK_ENTRY, timestamp: at(1), data });

function setup() {
	const home = mkdtempSync(join(tmpdir(), "castro-usage-"));
	const sessionsDir = join(home, "sessions");
	const dir = join(sessionsDir, "--w-shop--");
	mkdirSync(dir, { recursive: true });
	const file = (name: string) => join(dir, name);
	const projectOf = (cwd: string) => `/projects/${cwd.split("/").at(-1)}`;
	const count = (...files: string[]) => countUsage({ home, files: files.map(file), projectOf });
	const rows = () => {
		const history = new UsageHistory(home);
		try {
			return history.since("2000-01-01");
		} finally {
			history.close();
		}
	};
	return { home, sessionsDir, file, projectOf, count, rows };
}

describe("counting what sessions used", () => {
	it("adds up the requests of a day by project, task and model, and goes on where it stopped", async () => {
		const { file, count, rows } = setup();
		writeFileSync(
			file("a.jsonl"),
			header(5) + answer(5, 20, 0.5) + task({ id: "t1", name: "tides" }) + answer(5, 30, 1),
		);
		await count("a.jsonl");
		const day = dayOf(Date.parse(at(5)));
		const of = { day, project: "/projects/shop", provider: "anthropic", model: "opus" };
		const one = { ...of, requests: 1, input: 10, cacheRead: 100, cacheWrite: 1 };
		expect(rows()).toEqual([
			{ ...one, output: 20, cost: 0.5 },
			{ ...one, task: "tides", output: 30, cost: 1 },
		]);

		// A line that is still being written waits for its end.
		const next = answer(5, 5, 0.25);
		appendFileSync(file("a.jsonl"), next.slice(0, 50));
		await count("a.jsonl");
		appendFileSync(file("a.jsonl"), next.slice(50) + task({ id: null }) + answer(6, 1, 2, "haiku"));
		await count("a.jsonl");
		await count("a.jsonl");
		expect(
			rows().map(({ day, task, model, requests, output, cost }) => [day, task, model, requests, output, cost]),
		).toEqual([
			[day, undefined, "opus", 1, 20, 0.5],
			[day, "tides", "opus", 2, 35, 1.25],
			[dayOf(Date.parse(at(6))), undefined, "haiku", 1, 1, 2],
		]);
	});

	it("knows what a task of a project cost, over all its sessions, by whom it was asked", async () => {
		const { home, file, count } = setup();
		const tides = task({ id: "tides" });
		writeFileSync(file("a.jsonl"), header(5) + answer(5, 1, 9) + tides + answer(5, 1, 0.5) + answer(6, 1, 1));
		writeFileSync(file("b.jsonl"), header(6) + tides + answer(6, 1, 2, "gpt", "openai"));
		writeFileSync(file("c.jsonl"), header(6, "/w/blog") + tides + answer(6, 1, 50));
		await count("a.jsonl", "b.jsonl", "c.jsonl");
		const history = new UsageHistory(home);
		expect(history.costOf("/projects/shop", "tides")).toEqual([
			{ provider: "anthropic", cost: 1.5 },
			{ provider: "openai", cost: 2 },
		]);
		history.close();
	});

	it("counts what asks a model beside the conversation too, and a summary as the model's that answered last", async () => {
		const { file, count, rows } = setup();
		const warm = { type: "usage", timestamp: at(5), kind: "cache_warm", provider: "anthropic", model: "opus" };
		const summary = { type: "compaction", timestamp: at(5), summary: "…", tokensBefore: 9, usage: usage(7, 0.1) };
		const failed = usage(0, 0);
		const nothing = { ...failed, input: 0, cacheRead: 0, cacheWrite: 0 };
		writeFileSync(
			file("a.jsonl"),
			header(5) +
				answer(5, 1, 1) +
				line({ ...warm, usage: usage(2, 0.02) }) +
				line(summary) +
				line({
					type: "message",
					timestamp: at(5),
					message: { role: "assistant", provider: "x", model: "y", usage: nothing },
				}),
		);
		await count("a.jsonl");
		expect(rows()).toMatchObject([{ model: "opus", requests: 3, output: 10 }]);
		expect(rows()[0]?.cost).toBeCloseTo(1.12);
	});

	it("does not count again what a fork was given of the session it comes from", async () => {
		const { file, count, rows } = setup();
		writeFileSync(file("a.jsonl"), header(5) + answer(5, 20, 0.5));
		writeFileSync(file("b.jsonl"), header(7) + answer(5, 20, 0.5) + answer(7, 3, 0.1));
		await count("a.jsonl", "b.jsonl");
		expect(rows().map(({ day, output }) => [day, output])).toEqual([
			[dayOf(Date.parse(at(5))), 20],
			[dayOf(Date.parse(at(7))), 3],
		]);
	});

	it("counts a file that was written again anew", async () => {
		const { file, count, rows } = setup();
		writeFileSync(file("a.jsonl"), header(5) + answer(5, 20, 0.5) + answer(5, 30, 1));
		await count("a.jsonl");
		writeFileSync(file("a.jsonl"), header(5) + answer(5, 7, 0.2));
		await count("a.jsonl");
		expect(rows()).toMatchObject([{ requests: 1, output: 7, cost: 0.2 }]);
	});

	it("keeps what a session used that is deleted as older than you keep them, also what was not counted yet", async () => {
		const { home, sessionsDir, file, projectOf, count, rows } = setup();
		writeFileSync(file("a.jsonl"), header(5) + answer(5, 20, 0.5));
		await count("a.jsonl");
		appendFileSync(file("a.jsonl"), answer(6, 3, 0.1));
		const options = { home, sessionsDir, projectOf, openFiles: () => new Set<string>() };
		await scanSessions(options);
		const history = { indexMonths: 3, deleteSessionsAfterMonths: 1 };
		const { deleted } = await scanSessions({ ...options, history, now: Date.now() + 90 * 24 * 60 * 60 * 1000 });
		expect(deleted).toBe(1);
		expect(rows().map(({ output }) => output)).toEqual([20, 3]);
		rmSync(home, { recursive: true });
	});
});
