// Scouts with the built castro (ADR-0035): each finds out one thing in a castro of its own that can only look, side by
// side, and the agent gets their answers alone, with their cost in the session; Esc calls them back.
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { openSessions } from "../../src/sessions/open-sessions.ts";
import { AGENT_READY, type CastroSandbox, STARTUP_MS } from "../support/sandbox.ts";
import { test } from "./fixtures.ts";
import { type ScriptStep, scriptedModel } from "./scripted-model.ts";

const [WHERE, WHO] = ["Where is the limit kept?", "Who calls it?"];

/** An agent that sends two scouts, each with what its model answers. */
function agentWithScouts(sandbox: CastroSandbox, scouts: Record<string, ScriptStep[]>) {
	writeFileSync(join(sandbox.cwd, "limit.ts"), "export const LIMIT = 120;\n");
	const model = scriptedModel(sandbox, [
		{ toolCalls: [{ name: "scout", arguments: { questions: Object.keys(scouts) } }] },
		{ text: "It is in limit.ts." },
	]);
	const script = join(sandbox.root, "scouts.json");
	writeFileSync(script, JSON.stringify(scouts));
	return sandbox.startTerminal([...model.args], { env: { ...model.env, CASTRO_TEST_SCOUTS: script } });
}

const entries = (sandbox: CastroSandbox) => {
	const files = globSync("sessions/**/*.jsonl", { cwd: sandbox.agentDir });
	// A scout leaves no session of its own.
	expect(files).toHaveLength(1);
	return readFileSync(join(sandbox.agentDir, files[0] as string), "utf8")
		.trim()
		.split("\n")
		.map(
			(line) =>
				JSON.parse(line) as {
					type: string;
					kind?: string;
					note?: string;
					message?: { toolName?: string; content?: { text?: string }[] };
				},
		);
};

describe("scouts", () => {
	test("look around side by side, and only their answers reach the agent", async ({ sandbox }) => {
		const agent = agentWithScouts(sandbox, {
			[WHERE]: [
				{ toolCalls: [{ name: "read", arguments: { path: "limit.ts" } }] },
				// It has nothing to write with, whatever it tries.
				{ toolCalls: [{ name: "write", arguments: { path: "limit.ts", content: "gone" } }] },
				{ toolCalls: [{ name: "bash", arguments: { command: "sleep 1; rm limit.ts" } }] },
				{ text: "In **limit.ts:1**, as `LIMIT`." },
			],
			[WHO]: [{ error: { message: "The model is away" } }],
		});
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Find the limit\r");
			await agent.waitForScreen(/Scouting 2 questions/, 30_000);
			await agent.waitForScreen("It is in limit.ts.", 60_000);
			await agent.waitForScreen(/Scouted 2 questions {2}3 steps/);
			// Closed it shows only what went wrong, and opened what each found.
			await agent.waitForScreen(/✗ Who calls it\? {2}The model is away/);
			expect(agent.screen()).not.toContain("In limit.ts:1");
			agent.write("\x0f");
			await agent.waitForScreen("In limit.ts:1, as LIMIT.");
			expect(readFileSync(join(sandbox.cwd, "limit.ts"), "utf8")).toBe("export const LIMIT = 120;\n");
			const all = entries(sandbox);
			const answer = all.find(({ message }) => message?.toolName === "scout")?.message?.content?.[0]?.text;
			expect(answer).toBe(
				`## ${WHERE}\n\nIn **limit.ts:1**, as \`LIMIT\`.\n\n## ${WHO}\n\n(No answer: The model is away)`,
			);
			expect(all.filter(({ kind, note }) => kind === "subagent" && note === "scout").length).toBeGreaterThanOrEqual(4);
			expect(openSessions(sandbox.home)).toHaveLength(1);
		} finally {
			agent.dispose();
		}
	});

	test("come back at once as you stop the agent", async ({ sandbox }) => {
		const agent = agentWithScouts(sandbox, {
			[WHERE]: [{ toolCalls: [{ name: "grep", arguments: { pattern: "LIMIT" } }] }, { waitMs: 60_000, text: "Late." }],
		});
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Find the limit\r");
			await agent.waitForScreen(/· Where is the limit kept\? {2}Searching/, 30_000);
			agent.write("\x1b");
			await agent.waitForScreen(/─ stopped · /, 10_000);
		} finally {
			agent.dispose();
		}
	});
});
