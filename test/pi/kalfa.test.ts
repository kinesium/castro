// kalfa in the built castro (ADR-0031): the question before the first session and /kalfa, its release installed on
// Castro's own Node, and what its Modules load, set and refuse in a session.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, inject } from "vitest";
import { installKalfa } from "../../src/kalfa/install.ts";
import { startReleasesServer } from "../support/releases-server.ts";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { test as plainTest, kalfaTest as test } from "./fixtures.ts";
import { repository } from "./repository.ts";
import { type ScriptStep, scriptedModel, systemPrompts } from "./scripted-model.ts";

const shell = (command: string): ScriptStep => ({ toolCalls: [{ name: "bash", arguments: { command } }] });

describe("choosing how agents work", () => {
	test("is asked before the first session, and /kalfa changes it for the one that goes on", async ({
		sandbox,
		kalfa,
	}) => {
		const choice = join(sandbox.home, ".castro", "kalfa.json");
		const use = () => (JSON.parse(readFileSync(choice, "utf8")) as { use: string }).use;
		rmSync(choice);
		repository(sandbox, "feat/login");
		const model = scriptedModel(sandbox, [{ text: "Hello." }]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		try {
			await agent.waitForScreen("How should agents work here?", STARTUP_MS);
			await agent.waitForScreen("As kalfa is set up on this Mac");
			// None.
			agent.write("3");
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			expect(use()).toBe("off");
			agent.write("/note A dark mode\r");
			await agent.waitForScreen("it is off; /kalfa turns it on", 10_000);

			agent.write("/kalfa\r");
			await agent.waitForScreen("How should agents work here?", 10_000);
			agent.write("2");
			await agent.waitForScreen("What agents work by", 10_000);
			await agent.waitForScreen(/❯ ● Guardrails/, 10_000);
			// The meter is what Castro does itself.
			expect(agent.screen()).not.toContain("Context meter");
			agent.write(" ");
			await agent.waitForScreen(/❯ ○ Guardrails/, 10_000);
			agent.write("\r");
			await agent.waitForScreen(/Agents work by kalfa: .*Tasks and notes/, 20_000);
			expect(use()).toBe("on");
			// The session begins again with it, and what you type while it does goes nowhere, so it is typed until it holds.
			const deadline = Date.now() + 30_000;
			while (!kalfa("planner", "note", "list").includes("A dark mode")) {
				if (Date.now() > deadline) throw new Error(`The note never came:\n${agent.screen()}`);
				agent.write("/note A dark mode\r");
				await new Promise((resolve) => setTimeout(resolve, 2000));
			}
			agent.write("\x04");
			await agent.waitForExit();
		} finally {
			agent.dispose();
		}
	});

	plainTest("installs kalfa's release where the Mac has none, on Castro's own Node", async ({ sandbox }) => {
		const packed = join(sandbox.root, "release");
		const source = dirname(dirname(inject("kalfa")));
		execFileSync(process.execPath, [join(source, "scripts", "pack.ts"), packed], { cwd: source, stdio: "ignore" });
		const [file = ""] = readdirSync(packed);
		const version = /^kalfa-(.+)\.tar\.gz$/.exec(file)?.[1];
		const releases = await startReleasesServer({
			repository: "kinesium/kalfa",
			latestTag: `v${version}`,
			files: {
				[`v${version}/${file}`]: readFileSync(join(packed, file)),
				[`v${version}/${file}.sigstore.json`]: "{}",
			},
		});
		// Without a Node on the PATH, as on a Mac that has only Castro's.
		const env = { ...sandbox.env, PATH: "/usr/bin:/bin", CASTRO_RELEASES_URL: releases.url };
		try {
			expect(await installKalfa(async () => () => {}, { env })).toEqual({ version, isNew: true });
		} finally {
			await releases.close();
		}
		const installed = join(sandbox.home, ".local", "bin", "kalfa");
		expect(existsSync(installed)).toBe(true);
		const run = (...args: string[]) =>
			execFileSync(installed, args, {
				cwd: sandbox.cwd,
				env: { ...env, KALFA_NODE: process.execPath },
				encoding: "utf8",
			});
		run("setup", "install", "--harness", "castro");
		// From here on it finds the Node that Castro runs on by itself.
		expect(execFileSync(installed, ["setup", "modules"], { cwd: sandbox.cwd, env, encoding: "utf8" })).toMatch(
			/on +planner/,
		);
	});
});

/** A Module of your own, which says a word on each message, and ends the run once the agent made the file enough. */
const PROBE = {
	"module.yaml":
		"schema: 2\ntitle: Probe\nsummary: Says a word\nabout: Says a word.\nevents:\n  prompt.submit:\n  tool.after:\n",
	"module.ts": `import { existsSync } from "node:fs";
export default {
	on: {
		"prompt.submit": ({ prompt }) => ({ context: "Heard: " + prompt }),
		"tool.after": ({ cwd }) => (existsSync(cwd + "/enough") ? { stop: "That is enough" } : undefined),
	},
};
`,
};

describe("a session with kalfa", () => {
	test("hears a Module on a message sent while the agent works, and ends the run where it says so", async ({
		sandbox,
		kalfa,
	}) => {
		repository(sandbox, "feat/login");
		const module = join(sandbox.root, "probe");
		mkdirSync(module);
		for (const [file, text] of Object.entries(PROBE)) writeFileSync(join(module, file), text);
		kalfa("setup", "modules", "add", module);
		kalfa("setup", "enable", "probe");
		const model = scriptedModel(sandbox, [
			shell("sleep 4"),
			{ text: "Slept." },
			shell("touch enough"),
			{ text: "Went on." },
		]);
		const agent = sandbox.startTerminal(model.args, { env: model.env });
		const session = () => {
			const [folder = ""] = readdirSync(join(sandbox.agentDir, "sessions"));
			const dir = join(sandbox.agentDir, "sessions", folder);
			return readFileSync(join(dir, readdirSync(dir)[0] ?? ""), "utf8");
		};
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Sleep\r");
			await agent.waitForScreen("sleep 4", 30_000);
			agent.write("And the menu\r");
			await agent.waitForScreen("Slept.", 30_000);
			expect(session()).toContain("Heard: And the menu");

			agent.write("Enough\r");
			await agent.waitForScreen("That is enough", 30_000);
			await new Promise((resolve) => setTimeout(resolve, 1000));
			expect(agent.screen()).not.toContain("Went on.");
		} finally {
			agent.dispose();
		}
	});

	test("has its skills, its variables and its refusals", async ({ sandbox, kalfa }) => {
		repository(sandbox, "feat/login");
		kalfa("rules", "add", "--layer", "personal", "--summary", "Keep each line short");
		const results = join(sandbox.root, "results.jsonl");
		const model = scriptedModel(sandbox, [
			shell("git push --no-verify origin HEAD:main"),
			shell("echo harness=$KALFA_HARNESS; kalfa planner task list"),
			shell("git clean -fd"),
			{ text: "Done." },
		]);
		const ran = await sandbox.run([...model.args, "-p", "Push it"], {
			env: { ...model.env, CASTRO_TEST_PROBE: "system-prompt", CASTRO_TEST_RESULTS: results },
		});
		expect(ran.status, ran.stderr).toBe(0);
		const [prompt = ""] = systemPrompts(results);
		expect(prompt).toContain("- Keep each line short");
		expect(prompt).toContain("<name>recall</name>");
		const [folder = ""] = readdirSync(join(sandbox.agentDir, "sessions"));
		const dir = join(sandbox.agentDir, "sessions", folder);
		const session = readFileSync(join(dir, readdirSync(dir)[0] ?? ""), "utf8");
		expect(session).toContain("kalfa guardrails refused");
		expect(session).toContain("harness=castro");
		// A command that throws work away asks you first, and nobody can answer in print mode.
		expect(session).toContain("The user did not allow this command.");
	});
});
