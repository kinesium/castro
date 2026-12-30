import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { aTask } from "../../test/support/a-task.ts";
import { standInKalfa } from "../../test/support/stand-in-kalfa.ts";
import { withoutRepositoryVariables, workspaceOf } from "../workspace.ts";
import { planStart, startOnTask, typedPath } from "./task-start.ts";

let root: string;
let kalfa: ReturnType<typeof standInKalfa>;

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "castro-start-")));
	kalfa = standInKalfa(root, {
		"planner task start": "Task let-people-in started: /memory/tasks/let-people-in.md",
		"planner task update": "Task cart updated",
	});
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function git(cwd: string, ...args: string[]): void {
	execFileSync("git", ["-C", cwd, ...args], {
		env: { ...withoutRepositoryVariables(process.env), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
		stdio: "ignore",
	});
}

function repository(name: string): string {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	git(dir, "init", "-q", "-b", "main");
	writeFileSync(join(dir, "README.md"), "x\n");
	git(dir, "add", ".");
	git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--no-verify", "-m", "x");
	return dir;
}

const projectAt = (folder: string) => workspaceOf(folder).projectDir;

describe("starting an agent on a task", () => {
	it("starts in a checkout of the task's project, and refuses one of another project", () => {
		const app = repository("app");
		const other = repository("other");
		const task = aTask("cart", { project: projectAt(app), branches: ["feat/cart"] });
		expect(planStart(app, { task, main: app })).toMatchObject({ kind: "checkout", workspace: { root: app } });
		expect(() => planStart(other, { task, main: app })).toThrow(/is not a checkout of app, which cart belongs to/);
	});

	it("makes a worktree on the task's branch at a path that does not exist", async () => {
		const app = repository("app");
		git(app, "branch", "feat/cart");
		const task = aTask("cart", { project: projectAt(app), branches: ["feat/cart"] });
		const path = join(root, "worktrees", "app-cart");
		expect(planStart(path, { task, main: app })).toMatchObject({
			kind: "worktree",
			branch: "feat/cart",
			existing: true,
		});
		const started = await startOnTask(path, { task, main: app });
		expect(started).toEqual({ there: false, said: `Start it with: cd ${path} && castro --task cart` });
		expect(projectAt(path)).toBe(task.project);
		expect(kalfa.asked()).toEqual([]);
	});

	it("gives a task without a branch a new one named after it", async () => {
		const app = repository("app");
		const task = aTask("cart", { project: projectAt(app) });
		const path = join(root, "app-cart");
		await startOnTask(path, { task, main: app });
		expect(kalfa.asked()).toMatchObject([
			{ args: ["planner", "task", "update", "--task", "cart", "--add-branch", "cart"], cwd: path },
		]);
	});

	it("puts a new task of a git project on a new branch named after it, and a task of another in a new folder", async () => {
		const app = repository("app");
		const path = join(root, "app-login");
		const target = { goal: "Let people in", project: projectAt(app), main: app };
		expect(planStart(path, target)).toMatchObject({
			kind: "worktree",
			branch: "let-people-in",
			existing: false,
			base: "main",
		});
		const { said } = await startOnTask(path, target);
		expect(said).toBe(`Start it with: cd ${path} && castro --task let-people-in`);
		// A goal none of whose letters can be in a branch's name leaves that to the folder.
		expect(planStart(join(root, "app-najava"), { ...target, goal: "Поправи ја најавата" })).toMatchObject({
			branch: "app-najava",
		});

		const fresh = join(root, "new", "tool");
		await startOnTask(fresh, { goal: "Start it" });
		expect(existsSync(fresh)).toBe(true);
		expect(kalfa.asked()).toMatchObject([
			{ args: ["planner", "task", "start", "--", "Let people in"], cwd: path },
			{ args: ["planner", "task", "start", "--", "Start it"], cwd: fresh },
		]);
	});

	it("starts a task of a project outside git only in its folder", () => {
		const folder = join(root, "notes");
		mkdirSync(folder);
		const task = aTask("write", { project: projectAt(folder) });
		expect(() => planStart(join(root, "elsewhere"), { task, main: folder })).toThrow(
			/outside git, so it starts in its folder/,
		);
	});

	it("reads ~ as your home folder", () => {
		expect(typedPath("~/projects/x", "/Users/me")).toBe("/Users/me/projects/x");
		expect(typedPath("projects/x", "/Users/me")).toBe("/Users/me/projects/x");
		expect(typedPath("/tmp/x/", "/Users/me")).toBe("/tmp/x");
	});
});
