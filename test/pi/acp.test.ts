// Castro in an ACP client (ADR-0031): the built castro acp, spoken to with the protocol's own client library, shows what
// the agent does, asks you in the client's forms and permission prompts, carries a thread on through a handoff, and
// opens an earlier session as it was.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { methods } from "@agentclientprotocol/sdk";
import type { JsonObject } from "@earendil-works/pi-ai";
import { describe, expect } from "vitest";
import type { CastroSandbox } from "../support/sandbox.ts";
import { TestClient, ZED } from "./acp-client.ts";
import { test } from "./fixtures.ts";
import { type ScriptStep, scriptedModel } from "./scripted-model.ts";

/** Runs a client against castro acp with a scripted model, stopping it at the end. */
async function withClient<T>(
	sandbox: CastroSandbox,
	steps: ScriptStep[],
	run: (client: TestClient) => Promise<T>,
	capabilities = ZED,
): Promise<T> {
	const client = await TestClient.start(sandbox, scriptedModel(sandbox, steps), capabilities);
	try {
		return await run(client);
	} finally {
		await client.stop();
	}
}

const edit = (oldText: string, newText: string) => ({
	name: "edit",
	arguments: { path: "app.txt", edits: [{ oldText, newText }] },
});

describe("castro acp", () => {
	test("shows what the agent does, and opens the session again as it was", async ({ sandbox }) => {
		const { cwd } = sandbox;
		writeFileSync(join(cwd, "app.txt"), "first line\n");
		const steps: ScriptStep[] = [
			{
				thinking: "Let me see.",
				text: "I look first.",
				toolCalls: [{ name: "bash", arguments: { command: "echo found; exit 3" } }, edit("first", "1st")],
			},
			{ text: "Changed it." },
		];
		const shown = [
			"thinks: Let me see.",
			"agent: I look first.",
			"echo found; exit 3 failed: found\n(3)",
			"Edit app.txt completed",
			"agent: Changed it.",
		];
		const id = await withClient(sandbox, steps, async (client) => {
			const { sessionId, configOptions } = await client.agent.request(methods.agent.session.new, {
				cwd,
				mcpServers: [],
			});
			expect(configOptions?.map(({ id, currentValue }) => [id, currentValue])).toEqual([
				["mode", "edit"],
				["model", "castro-test/scripted"],
			]);
			expect(await client.prompt(sessionId, "Shorten it")).toBe("end_turn");
			expect(client.conversation()).toEqual(shown);
			expect(client.updates).toContainEqual(
				expect.objectContaining({
					content: [{ type: "diff", path: join(cwd, "app.txt"), oldText: "first", newText: "1st" }],
				}),
			);
			return sessionId;
		});
		await withClient(sandbox, [{ text: "Nothing more." }], async (client) => {
			const { sessions } = await client.agent.request(methods.agent.session.list, { cwd });
			expect(sessions.map(({ sessionId, title }) => [sessionId, title])).toEqual([[id, "Shorten it"]]);
			await client.agent.request(methods.agent.session.load, { sessionId: id, cwd, mcpServers: [] });
			expect(client.conversation()).toEqual(["you: Shorten it", ...shown]);
			expect(await client.prompt(id, "What else?")).toBe("end_turn");
			expect(client.conversation().at(-1)).toBe("agent: Nothing more.");
		});
	});

	test("asks in the client's forms and permission prompts", async ({ sandbox }) => {
		const app = join(sandbox.cwd, "app.txt");
		writeFileSync(app, "first line\n");
		const options: JsonObject[] = [{ label: "SQLite", about: "One file", recommended: true }, { label: "Postgres" }];
		const steps: ScriptStep[] = [
			{ toolCalls: [{ name: "ask", arguments: { questions: [{ name: "Storage", question: "Where?", options }] } }] },
			{ text: "SQLite it is.", toolCalls: [edit("first", "1st")] },
			{ toolCalls: [edit("line", "row")] },
			{ toolCalls: [edit("first", "second")] },
			{ text: "Done." },
		];
		await withClient(sandbox, steps, async (client) => {
			const { sessionId } = await client.agent.request(methods.agent.session.new, {
				cwd: sandbox.cwd,
				mcpServers: [],
			});
			const { configOptions } = await client.agent.request(methods.agent.session.setConfigOption, {
				sessionId,
				configId: "mode",
				value: "ask",
			});
			expect(configOptions[0]).toMatchObject({ id: "mode", currentValue: "ask" });
			client.formAnswers.push({ answer1: "0" }, { why: "Keep the words" });
			client.permissionAnswers.push("say", "always");
			expect(await client.prompt(sessionId, "Store it")).toBe("end_turn");
			expect(client.forms[0]).toMatchObject({
				message: "Where?",
				requestedSchema: {
					properties: {
						answer1: {
							oneOf: [
								{ const: "0", title: "SQLite (recommended)", description: "One file" },
								{ const: "1", title: "Postgres" },
							],
						},
					},
				},
			});
			// The first was rejected, the second accepted for the rest of the session, so the third asked nothing.
			expect(client.permissions.map(({ toolCall }) => toolCall.content)).toEqual([
				[{ type: "diff", path: app, oldText: "first line\n", newText: "1st line\n" }],
				[{ type: "diff", path: app, oldText: "first line\n", newText: "first row\n" }],
			]);
			expect(readFileSync(app, "utf8")).toBe("second row\n");
			expect(client.updates).toContainEqual({ sessionUpdate: "current_mode_update", currentModeId: "edit" });
		});
	});

	test("carries a thread on through a handoff, with a message sent meanwhile", async ({ sandbox }) => {
		const { cwd } = sandbox;
		const steps: ScriptStep[] = [
			{ text: "Built it." },
			// The handoff's turn, long enough to send a message in.
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 1" } }] },
			{ text: "The form is built; its tests are left." },
			{ text: "Tested it." },
		];
		const id = await withClient(sandbox, steps, async (client) => {
			const { sessionId } = await client.agent.request(methods.agent.session.new, { cwd, mcpServers: [] });
			await client.prompt(sessionId, "Build the form");
			const handoff = client.prompt(sessionId, "/handoff");
			await client.until("handoff's turn", (lines) => lines.some((line) => line.startsWith("sleep 1 in_progress")));
			expect(await client.prompt(sessionId, "Test it too")).toBe("end_turn");
			expect(await handoff).toBe("end_turn");
			expect(client.conversation()).toEqual([
				"agent: Built it.",
				"renewal completed",
				"sleep 1 completed: (0)",
				"agent: Tested it.",
			]);
			return sessionId;
		});
		await withClient(sandbox, [{ text: "All of it." }], async (client) => {
			const { sessions } = await client.agent.request(methods.agent.session.list, {});
			expect(sessions.map(({ sessionId }) => sessionId)).toEqual([id]);
			await client.agent.request(methods.agent.session.load, { sessionId: id, cwd, mcpServers: [] });
			const loaded = client.conversation();
			expect(loaded.slice(0, 2)).toEqual(["you: Build the form", "agent: Built it."]);
			expect(loaded.slice(-3)).toEqual(["renewal completed", "you: Test it too", "agent: Tested it."]);
			await client.prompt(id, "Is it done?");
			expect(client.conversation().at(-1)).toBe("agent: All of it.");
		});
	});

	test("shows work that starts by itself, says why a run failed, and stops what you cancel", async ({ sandbox }) => {
		const options: JsonObject[] = [{ label: "Yes" }, { label: "No" }];
		const steps: ScriptStep[] = [
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 1; echo ready", run_in_background: true } }] },
			{ text: "It runs." },
			{ text: "It is ready." },
			{ error: { message: "The model is not there" } },
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 60" } }] },
			{ toolCalls: [{ name: "ask", arguments: { questions: [{ name: "Go", question: "Go on?", options }] } }] },
			// The turn of the handoff that is cancelled, and nothing for the message sent during it.
			{ toolCalls: [{ name: "bash", arguments: { command: "sleep 61" } }] },
			{ text: "Going on." },
		];
		await withClient(sandbox, steps, async (client) => {
			const cancelOnce = async (prompt: Promise<string>, what: string, seen: (lines: string[]) => boolean) => {
				await client.until(what, seen);
				await client.agent.notify(methods.agent.session.cancel, { sessionId });
				expect(await prompt).toBe("cancelled");
			};
			const { sessionId } = await client.agent.request(methods.agent.session.new, {
				cwd: sandbox.cwd,
				mcpServers: [],
			});
			expect(await client.prompt(sessionId, "Start it")).toBe("end_turn");
			await client.until("answer to the command's end", (lines) => lines.includes("agent: It is ready."));
			expect(client.conversation().at(-2)).toMatch(/^agent: Background command bg1 exited with code 0/);
			await expect(client.prompt(sessionId, "Try another")).rejects.toThrow("The model is not there");

			const running = (command: string) => (lines: string[]) => lines.includes(`${command} in_progress`);
			await cancelOnce(client.prompt(sessionId, "Wait for it"), "command", running("sleep 60"));
			expect(client.conversation().at(-1)).toMatch(/^sleep 60 failed/);

			client.holdForms = true;
			await cancelOnce(client.prompt(sessionId, "Ask me"), "question", () => client.forms.length > 0);

			const handoff = client.prompt(sessionId, "/handoff");
			await client.until("handoff's turn", running("sleep 61"));
			const held = client.prompt(sessionId, "And this?");
			await cancelOnce(held, "handoff's turn", running("sleep 61"));
			expect(await handoff).toBe("cancelled");
			// The message cancelled with the handoff never reached the agent, whose next answer is to the next one.
			expect(await client.prompt(sessionId, "Go on")).toBe("end_turn");
			expect(client.conversation().at(-1)).toBe("agent: Going on.");
		});
	});

	test("asks to log in where no model is, and whether to trust a project of its own", async ({ sandbox }) => {
		const { cwd } = sandbox;
		const client = await TestClient.start(sandbox, { args: [], env: {} });
		await expect(
			client.agent.request(methods.agent.session.new, { cwd, mcpServers: [] }).finally(() => client.stop()),
		).rejects.toMatchObject({ code: -32000 });

		const skill = join(cwd, ".castro", "skills", "ship");
		mkdirSync(skill, { recursive: true });
		writeFileSync(join(skill, "SKILL.md"), "---\nname: ship\ndescription: How we ship\n---\nShip it.\n");
		await withClient(sandbox, [], async (client) => {
			client.formAnswers.push({ trust: "yes" });
			const { sessionId } = await client.agent.request(methods.agent.session.new, { cwd, mcpServers: [] });
			expect(client.forms).toHaveLength(1);
			await client.agent.request(methods.agent.session.close, { sessionId });
			// The answer is kept, so another session asks nothing and has the project's skill.
			await client.agent.request(methods.agent.session.new, { cwd, mcpServers: [] });
			expect(client.forms).toHaveLength(1);
			await client.until("skill", () =>
				client.updates.some(
					(update) =>
						update.sessionUpdate === "available_commands_update" &&
						update.availableCommands.some(({ name }) => name === "skill:ship"),
				),
			);
		});
	});
});
