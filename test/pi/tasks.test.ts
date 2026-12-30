// Tasks and notes with the built castro and kalfa, which keeps them (the spec's "Tasks and sessions"; ADR-0031): an
// agent working on one through kalfa's commands, a new session on its branch having it, castro --task, the task in the
// message box and in the open session's record, /note and castro note, and the finishing dialog.
import { join } from "node:path";
import { describe, expect } from "vitest";
import { openSessions } from "../../src/sessions/open-sessions.ts";
import { kalfaReads, type SandboxKalfa, kalfaTest as test } from "./fixtures.ts";
import { git, repository } from "./repository.ts";
import { type ScriptStep, scriptedModel, systemPrompts } from "./scripted-model.ts";

const shell = (command: string): ScriptStep => ({ toolCalls: [{ name: "bash", arguments: { command } }] });

const update = (steps: string) => `kalfa planner task update <<'EOF'\n**Steps:**\n${steps}\nEOF`;

interface ListedTask {
	id: string;
	status: string;
	branches: string[];
}

const task = (kalfa: SandboxKalfa, id: string): ListedTask | undefined =>
	(JSON.parse(kalfa("planner", "task", "list", "--json")) as { tasks: ListedTask[] }).tasks.find(
		(each) => each.id === id,
	);

interface ListedNote {
	title: string;
	state: string;
	task?: { id: string };
}

const notes = (kalfa: SandboxKalfa) =>
	(JSON.parse(kalfa("planner", "note", "list", "--all", "--json")) as { notes: ListedNote[] }).notes;

describe("tasks", () => {
	test("are kept by the agent, and a new session on the task's branch has it", async ({ sandbox, kalfa }) => {
		repository(sandbox, "fix/restart");
		const results = join(sandbox.root, "results.jsonl");
		const first = scriptedModel(sandbox, [
			shell('kalfa planner task start "Keep the flags castro started with" --done-when "a restart has them"'),
			shell(`git switch -q -c fix/restart-flags\n${update("- [x] Read restart.ts\n- [ ] Pass the flags on")}`),
			{ text: "Started the task fix-restart." },
		]);
		const env = { ...first.env, CASTRO_TEST_PROBE: "system-prompt", CASTRO_TEST_RESULTS: results };
		const created = await sandbox.run([...first.args, "-p", "Fix /restart"], { env });
		expect(created.status, created.stderr).toBe(0);
		// The branch the agent switched to is the task's too, so a session on it has the task.
		expect(task(kalfa, "fix-restart")).toMatchObject({
			status: "open",
			branches: ["fix/restart", "fix/restart-flags"],
			sessions: [{ host: "castro" }],
			live: { steps: [{ done: true }, { text: "Pass the flags on", done: false }] },
		});
		expect(systemPrompts(results)[0]).toMatch(/<memory>\n.*Tasks \(kalfa planner\): start one with.*<\/memory>/s);

		const second = scriptedModel(sandbox, [{ text: "On it." }]);
		const continued = await sandbox.run([...second.args, "-p", "Carry on"], {
			env: { ...second.env, CASTRO_TEST_PROBE: "system-prompt", CASTRO_TEST_RESULTS: results },
		});
		expect(continued.status, continued.stderr).toBe(0);
		const memory = systemPrompts(results).at(-1) ?? "";
		expect(memory).toContain("- fix-restart: Keep the flags castro started with");
		expect(memory).toMatch(/- \[x\] Read restart\.ts\n +- \[ \] Pass the flags on/);
	});

	test("castro --task starts the task it names, and the agent shows it in place of the session's title", async ({
		sandbox,
		kalfa,
	}) => {
		repository(sandbox, "feat/login");
		const model = scriptedModel(sandbox, [
			shell(update("- [x] One\n- [ ] Two\n- [ ] Three")),
			{ text: "Planned." },
			shell("printf '**Done:** Merged as #7\\n' | kalfa planner task close"),
			{ text: "Finished login." },
		]);
		const agent = sandbox.startTerminal([...model.args, "--task", "login"], { env: model.env });
		try {
			await agent.waitForScreen("Started the task login for this session", 30_000);
			expect(task(kalfa, "login")?.branches).toEqual(["feat/login"]);
			agent.write("Plan it\r");
			await agent.waitForScreen("Planned.", 30_000);
			await agent.waitForScreen("login ▪▫▫", 10_000);
			const deadline = Date.now() + 10_000;
			while (openSessions(sandbox.home)[0]?.task?.label !== "login 1/3") {
				if (Date.now() > deadline) throw new Error(JSON.stringify(openSessions(sandbox.home)));
				await new Promise((resolve) => setTimeout(resolve, 100));
			}

			agent.write("/note A dark mode for the orchestrator\r");
			await agent.waitForScreen('Added the note "A dark mode for the orchestrator"', 10_000);
			agent.write("/note\r");
			await agent.waitForScreen("╭─ Notes", 10_000);
			agent.write("\r");
			await agent.waitForScreen(/❯ A dark mode for the orchestrator +│$/m, 10_000);
			agent.write("\x03");

			// A switch made elsewhere in the checkout, as by another agent, is told and not recorded.
			git(sandbox, "switch", "-q", "-c", "someone-else");
			await agent.waitForScreen("The branch changed to someone-else outside this session", 10_000);
			expect(task(kalfa, "login")?.branches).toEqual(["feat/login"]);
			git(sandbox, "switch", "-q", "feat/login");
			git(sandbox, "branch", "-q", "-D", "someone-else");

			// Once the agent closed it, the dialog offers the branch, whose work is all on main.
			agent.write("Ship it\r");
			await agent.waitForScreen("╭─ Finish login", 30_000);
			await agent.waitForScreen("● branch feat/login", 30_000);
			agent.write("\r");
			await agent.waitForScreen("Deleted the branch feat/login", 30_000);
			// Castro moved the checkout to main itself, which is no switch made elsewhere.
			await new Promise((resolve) => setTimeout(resolve, 500));
			expect(agent.screen()).not.toContain("The branch changed to main");
			expect(task(kalfa, "login")?.status).toBe("closed");
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});

	test("a note taken up is one with the task that came of it, and ends with that", async ({ sandbox, kalfa }) => {
		repository(sandbox, "main-work");
		const added = await sandbox.run(["note", "A dark mode"]);
		expect(added.status, added.stderr).toBe(0);
		const model = scriptedModel(sandbox, [
			shell('kalfa planner task start "A dark mode" --done-when "it is dark" --task dark --no-branch'),
			{ text: "Started dark." },
			shell('kalfa planner task start "Fix the login" --done-when "people get in" --task login --no-branch'),
			{ text: "Started login." },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		const noteIs = async (expected: Partial<ListedNote>) => {
			const deadline = Date.now() + 10_000;
			for (;;) {
				const [note] = notes(kalfa);
				if (note && note.state === expected.state && note.task?.id === expected.task?.id) return;
				if (Date.now() > deadline) throw new Error(`${JSON.stringify(note)}\n${agent.screen()}`);
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		};
		try {
			await agent.waitForScreen("scripted", 30_000);
			agent.write("/note\r");
			await agent.waitForScreen("╭─ Notes", 10_000);
			agent.write("\r");
			await agent.waitForScreen(/❯ A dark mode +│$/m, 10_000);
			agent.write("\r");
			await agent.waitForScreen("Started dark.", 30_000);
			await noteIs({ state: "inbox", task: { id: "dark" } });

			// It is the task while that is in work, and done once it is.
			agent.write("/note\r");
			await agent.waitForScreen("No open notes.", 10_000);
			agent.write("\x1b");
			await expect.poll(() => agent.screen(), { timeout: 10_000 }).not.toContain("╭─ Notes");
			kalfaReads(sandbox, "**Done when:** holds - it is dark\n", "planner", "task", "close", "--task", "dark");
			await noteIs({ state: "done", task: { id: "dark" } });

			agent.write("/note\r");
			await agent.waitForScreen("╭─ Notes", 10_000);
			agent.write("a");
			await agent.waitForScreen("Notes that are done", 10_000);
			agent.write("o");
			await noteIs({ state: "inbox" });

			// Taken up again and thought better of, it is none that the next task came of.
			agent.write("a");
			await agent.waitForScreen("1 open", 10_000);
			agent.write("\r");
			await agent.waitForScreen(/❯ A dark mode +│$/m, 10_000);
			agent.write("\x03");
			agent.write("Fix the login\r");
			await agent.waitForScreen("Started login.", 30_000);
			await agent.waitForScreen(/ login ─/, 10_000);
			await noteIs({ state: "inbox" });
		} finally {
			agent.dispose();
		}
	});

	test("castro note keeps a note for the folder's project, or for every one", async ({ sandbox, kalfa }) => {
		repository(sandbox, "main-work");
		const added = await sandbox.run(["note", "Let", "the", "orchestrator", "start", "agents"]);
		expect(added.status, added.stderr).toBe(0);
		expect(added.stdout).toContain('Added the note "Let the orchestrator start agents".');
		const general = await sandbox.run(["note", "--general", "A new tool"]);
		expect(general.status, general.stderr).toBe(0);
		expect(general.stdout).toContain('Added the note "A new tool" for every project.');
		expect(notes(kalfa).map(({ title, state }) => [title, state])).toEqual([
			["A new tool", "inbox"],
			["Let the orchestrator start agents", "inbox"],
		]);
	});
});
