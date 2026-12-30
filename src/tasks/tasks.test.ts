import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { aTask } from "../../test/support/a-task.ts";
import { standInKalfa } from "../../test/support/stand-in-kalfa.ts";
import { chooseKalfa } from "../kalfa/choice.ts";
import { ensureProjectDir, workspaceOf } from "../workspace.ts";
import {
	asTaskId,
	closeTask,
	createTask,
	findTask,
	isStale,
	loadTasks,
	openTasks,
	STALE_MS,
	taskLabel,
	taskOfSession,
} from "./tasks.ts";

let root: string;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-tasks-")));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

/** A task as kalfa's list has it. */
const listed = (id: string, more: object) => ({
	id,
	goal: `Do ${id}`,
	status: "open",
	branches: [],
	started: "2026-12-01",
	updated: "2026-12-05T10:00:00.000Z",
	record: `/memory/tasks/${id}.md`,
	...more,
});

describe("tasks", () => {
	it("are kalfa's, each of the project its folder is in, or that Castro knows by its key", async () => {
		const shop = join(root, "shop");
		mkdirSync(shop);
		const known = workspaceOf(shop);
		const elsewhere = ensureProjectDir({
			...known,
			projectIdentity: "github.com/kinesium/reef",
			projectDir: join(homedir(), ".castro", "projects", "reef-00000000"),
		});
		standInKalfa(root, {
			"planner task list --all": {
				tasks: [
					listed("cart", {
						folder: shop,
						project: "local/shop",
						live: {
							steps: [
								{ text: "one", done: true },
								{ text: "two", done: false },
							],
						},
						next: "The total",
					}),
					listed("reef", { project: "github.com/kinesium/reef", updated: "2026-12-06T10:00:00.000Z" }),
					listed("gone", { project: "github.com/ana/gone" }),
					listed("old", { folder: shop, status: "closed", closed: "2026-12-04" }),
				],
			},
		});
		await loadTasks();
		expect(openTasks().map(({ id, project, label }) => [id, project, label])).toEqual([
			["reef", elsewhere, "reef"],
			["cart", known.projectDir, "shop"],
			["gone", "", "gone"],
		]);
		expect(findTask(known.projectDir, "cart")).toMatchObject({
			next: "The total",
			worked: Date.parse("2026-12-05T10:00:00.000Z"),
			file: "/memory/tasks/cart.md",
		});
		expect(findTask(known.projectDir, "old")).toMatchObject({ status: "finished", finished: Date.parse("2026-12-04") });

		chooseKalfa("off");
		await loadTasks();
		expect(openTasks()).toEqual([]);
	});

	it("are started as yours, and asked for as the session's", async () => {
		const kalfa = standInKalfa(root, {
			"planner task start": "Task fix-login started: /memory/tasks/fix-login.md",
			"planner task show": { task: listed("fix-login", {}) },
			"planner task close": { refuses: "'Done when' is not answered" },
		});
		const run = { cwd: root, session: "s1" };
		expect(await createTask({ goal: "--fix the login", id: "fix-login" }, run)).toBe("fix-login");
		expect(await taskOfSession(run)).toBe("fix-login");
		// Its finish line is answered with your words.
		const task = aTask("fix-login", { doneWhen: "people get in" });
		await expect(closeTask(task, "Merged as #7", run)).rejects.toThrow("'Done when' is not answered");
		expect(kalfa.asked()).toEqual([
			{ args: ["planner", "task", "start", "--task", "fix-login", "--", "--fix the login"], input: "", cwd: root },
			{ args: ["planner", "task", "show", "--json"], input: "", cwd: root, session: "s1" },
			{
				args: ["planner", "task", "close", "--task", "fix-login"],
				input: "**Done:** Merged as #7\n\n**Done when:** holds — Merged as #7\n",
				cwd: root,
				session: "s1",
			},
		]);
	});

	it("are none of a session's only where kalfa says so, and not where it does not answer", async () => {
		const run = { cwd: root, session: "s1" };
		const kalfa = standInKalfa(root, { "planner task show": { refuses: "this session has no Task here" } });
		expect(await taskOfSession(run)).toBeUndefined();
		kalfa.answer({ "planner task show": "not a document" });
		await expect(taskOfSession(run)).rejects.toThrow("printed no JSON");
	});

	it("are named by what you typed, cut at a word's end", () => {
		expect(asTaskId("  Fix the Login / signup!  ")).toBe("fix-the-login-signup");
		expect(asTaskId("feat/cart_v2.1")).toBe("feat-cart_v2.1");
		expect(asTaskId("Move every page of the shop over to the new checkout")).toBe(
			"move-every-page-of-the-shop-over-to-the",
		);
		expect(asTaskId("a".repeat(60))).toBe("a".repeat(40));
		expect(asTaskId("Поправи")).toBe("");
	});

	it("show their name with their steps' progress, and go stale after two weeks untouched", () => {
		const steps = [
			{ text: "one", done: true },
			{ text: "two", done: false },
		];
		expect(taskLabel(aTask("steps", { steps }))).toBe("steps 1/2");
		expect(taskLabel(aTask("bare"))).toBe("bare");
		expect(isStale(aTask("steps"), STALE_MS - 1)).toBe(false);
		expect(isStale(aTask("steps"), STALE_MS + 1)).toBe(true);
		expect(isStale(aTask("steps", { status: "finished" }), STALE_MS + 1)).toBe(false);
	});
});
