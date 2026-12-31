// Runs that hold, with the built castro (ADR-0033; the spec's "Runs that hold"): at an account's limit until it resets,
// and as the connection is lost until it is back, and then the same turn goes on with the request that failed; Enter
// and a model you pick have it go on at once, Esc stops it, and a restart takes it up again. A run whose account is
// close to its limit, or that held with a context worth renewing, hands off first, and its continued session goes on.
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { openSessions } from "../../src/sessions/open-sessions.ts";
import { settingsFile } from "../../src/settings.ts";
import { AGENT_READY, type CastroSandbox, STARTUP_MS } from "../support/sandbox.ts";
import { addLogin, answers, sessions } from "./account-sessions.ts";
import { test } from "./fixtures.ts";
import { fiveHourLimit, type ScriptStep, scriptedModel } from "./scripted-model.ts";

const FIRST_STEP: ScriptStep = { toolCalls: [{ name: "bash", arguments: { command: "echo first-step" } }] };
const HANDOFF = ["## What I was doing", "Reading the log.", "## What comes next", "Read the rest."].join("\n\n");
/** A message whose context is worth renewing where the settings say 10,000 tokens are. */
const LONG_LOG = Array.from({ length: 2000 }, (_, i) => `Line ${i} of the build log, which goes on and on`).join("\n");

async function eventually(check: () => boolean, what: string, ms = 30_000): Promise<void> {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`${what} never happened`);
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

function settle(sandbox: CastroSandbox, settings: string): void {
	mkdirSync(join(sandbox.home, ".castro"), { recursive: true });
	writeFileSync(settingsFile(sandbox.home), settings);
}

/** The kinds of the session's entries that say what became of a run. */
const kindsOf = (session: ReturnType<typeof sessions>[number] | undefined, ...kinds: string[]) =>
	(session ?? []).map(({ type, customType }) => customType ?? type).filter((kind) => kinds.includes(kind));

/** Something that is there at an address, and answers unless it is to hang. */
function listen(port = 0, hangs = false): Promise<Server> {
	const server = createServer((_request, response) => {
		if (!hangs) response.writeHead(404).end();
	});
	return new Promise((resolve) => server.listen(port, "127.0.0.1", () => resolve(server)));
}

const portOf = (server: Server) => (server.address() as AddressInfo).port;

describe("a run that holds", () => {
	test("goes on in the same turn once its account's limit has reset", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [FIRST_STEP, fiveHourLimit(6000), { text: "Went on by itself." }]);
		const agent = sandbox.startTerminal([...model.args], { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Do the work\r");
			await agent.waitForScreen(/On hold until \d\d:\d\d {2}\d+s/, 30_000);
			await agent.waitForScreen(/○ On hold {2}as castro-test hit its 5-hour limit, until \d\d:\d\d/);
			await agent.waitForScreen("↵ go on now");
			// Nothing asks for you meanwhile, and the turn is not over for those who wait for its end.
			await eventually(() => openSessions(sandbox.home)[0]?.hold?.reason === "limit", "the record of the hold");
			const record = openSessions(sandbox.home)[0];
			expect(record?.state).toBe("working");
			expect(record?.detail).toMatch(/^On hold until \d\d:\d\d, as castro-test hit its 5-hour limit$/);
			await agent.waitForScreen("Went on by itself.", 40_000);
			await agent.waitForScreen(/● Went on {2}after [\d.]+s/);
			await eventually(() => openSessions(sandbox.home)[0]?.state === "idle", "the turn's end");
			expect(openSessions(sandbox.home)[0]?.hold).toBeUndefined();
		} finally {
			agent.dispose();
		}
		const [session] = sessions(sandbox.agentDir);
		expect(kindsOf(session, "castro-hold", "castro-turn", "castro-carry-on", "context_edit")).toEqual([
			"context_edit",
			"castro-hold",
			"castro-hold",
			"castro-turn",
		]);
		expect(answers(sandbox.agentDir).map(({ provider, text }) => [provider, text])).toEqual([
			["castro-test", ""],
			["castro-test", ""],
			["castro-test", "Went on by itself."],
		]);
	});

	test("goes on at once as you press Enter, and stops as you press Esc", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [fiveHourLimit(), fiveHourLimit(), { text: "Asked again." }]);
		const agent = sandbox.startTerminal([...model.args], { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Hello\r");
			await agent.waitForScreen(/On hold until \d\d:\d\d {2}(1h 59m|2h)/, 30_000);
			agent.write("\r");
			// The account is still at its limit, so it holds again.
			await eventually(() => agent.screen().split("○ On hold").length === 3, "the second hold");
			agent.write("\x1b");
			await eventually(() => openSessions(sandbox.home)[0]?.state === "idle", "the run stopping");
			expect(openSessions(sandbox.home)[0]?.detail).toBe("stopped");
			await eventually(() => !agent.screen().includes("go on now"), "the box without its hold");
			agent.write("Try again\r");
			await agent.waitForScreen("Asked again.", 30_000);
		} finally {
			agent.dispose();
		}
	});

	test("goes on at once with the model you pick, under another account", async ({ sandbox }) => {
		const model = scriptedModel(sandbox, [FIRST_STEP, fiveHourLimit(), { text: "Carried on." }]);
		addLogin(sandbox.agentDir, "castro-test-2", "work");
		const agent = sandbox.startTerminal([...model.args], { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Do the work\r");
			await agent.waitForScreen("On hold until", 30_000);
			agent.write("\x0c");
			await agent.waitForScreen("Pick a model to carry the work on with.");
			await agent.waitForScreen(/❯ scripted .* castro-test-2 +Castro test API key/);
			agent.write("\r");
			await agent.waitForScreen("● Went on  with castro-test-2, as castro-test hit its 5-hour limit");
			await agent.waitForScreen("Carried on.", 30_000);
			await agent.waitForScreen("scripted castro-test-2");
		} finally {
			agent.dispose();
		}
		expect(answers(sandbox.agentDir).at(-1)).toEqual({ provider: "castro-test-2", text: "Carried on." });
	});

	test("holds as the connection is lost, until the provider can be reached", async ({ sandbox }) => {
		const gone = await listen();
		const port = portOf(gone);
		await new Promise((resolve) => gone.close(resolve));
		const lost: ScriptStep = { error: { message: "fetch failed" } };
		const model = scriptedModel(sandbox, [FIRST_STEP, lost, lost, lost, lost, { text: "Back again." }]);
		// pi's own tries come first, at once here.
		writeFileSync(join(sandbox.agentDir, "settings.json"), '{ "retry": { "baseDelayMs": 1 } }');
		const env = { ...model.env, CASTRO_TEST_ADDRESS: `http://127.0.0.1:${port}/v1` };
		const agent = sandbox.startTerminal([...model.args], { env });
		let back: Server | undefined;
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Do the work\r");
			await agent.waitForScreen(`On hold  127.0.0.1:${port} could not be reached`, 30_000);
			await eventually(() => openSessions(sandbox.home)[0]?.hold?.reason === "connection", "the record of the hold");
			expect(agent.screen()).not.toContain("Back again.");
			back = await listen(port);
			await agent.waitForScreen("Back again.", 30_000);
		} finally {
			agent.dispose();
			back?.close();
		}
	});

	test("holds nothing once you stopped it before it could, and your next message is answered at once", async ({
		sandbox,
	}) => {
		// It takes seconds to find that nothing answers there, in which pi has not settled the run yet.
		const hanging = await listen(0, true);
		const model = scriptedModel(sandbox, [{ error: { message: "fetch failed" } }, { text: "Hello to you." }]);
		writeFileSync(join(sandbox.agentDir, "settings.json"), '{ "retry": { "maxRetries": 0 } }');
		const env = { ...model.env, CASTRO_TEST_ADDRESS: `http://127.0.0.1:${portOf(hanging)}/v1` };
		const agent = sandbox.startTerminal([...model.args], { env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Do the work\r");
			await agent.waitForScreen("fetch failed", 30_000);
			agent.write("\x1b");
			await eventually(() => openSessions(sandbox.home)[0]?.detail === "stopped", "the run stopping");
			agent.write("Hello\r");
			await agent.waitForScreen("Hello to you.", 10_000);
		} finally {
			agent.dispose();
			hanging.closeAllConnections();
			hanging.close();
		}
	});

	test("is taken up again by the agent that a restart starts in its place", async ({ sandbox }) => {
		// The castro that starts reads the script anew.
		const model = scriptedModel(sandbox, [fiveHourLimit(9000), { text: "Never said." }]);
		const agent = sandbox.startTerminal([...model.args], { env: model.env });
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("Do the work\r");
			await agent.waitForScreen("On hold until", 30_000);
			writeFileSync(model.env.CASTRO_TEST_SCRIPT as string, JSON.stringify([{ text: "Took it up." }]));
			agent.write("/restart\r");
			await agent.waitForScreen("Restarted on Castro", STARTUP_MS);
			expect(agent.screen()).not.toContain("Restart Castro?");
			await agent.waitForScreen("Takes up its work again", 30_000);
			await agent.waitForScreen("Took it up.", 40_000);
		} finally {
			agent.dispose();
		}
	});
});

describe("a handoff in the middle of a run", () => {
	/** The headers of an answer whose account has used so much of its 5-hour limit. */
	const used = (share: number) => ({
		"anthropic-ratelimit-unified-status": "allowed_warning",
		"anthropic-ratelimit-unified-5h-utilization": String(share),
		"anthropic-ratelimit-unified-5h-reset": String(Math.floor(Date.now() / 1000) + 3600),
	});

	test("comes as the account gets close to its limit, and the continued session goes on at once", async ({
		sandbox,
	}) => {
		settle(sandbox, "[handoff]\nidle-threshold = 10_000\n");
		const model = scriptedModel(sandbox, [
			{ ...FIRST_STEP, headers: used(0.97) },
			{ ...FIRST_STEP, headers: used(0.98) },
			{ text: HANDOFF, headers: used(0.98) },
			{ ...FIRST_STEP, headers: used(0.99) },
			{ text: "Read all of it.", headers: used(0.99) },
		]);
		const agent = sandbox.startTerminal([...model.args, `Read this log:\n${LONG_LOG}`], { env: model.env });
		try {
			await agent.waitForScreen("Read all of it.", 60_000);
			await agent.waitForScreen("● Carries the work on  as castro-test has used 98% of its 5-hour limit");
		} finally {
			agent.dispose();
		}
		const [first, continued, more] = sessions(sandbox.agentDir);
		expect(kindsOf(first, "castro-handoff-request", "castro-handed-off")).toEqual([
			"castro-handoff-request",
			"castro-handed-off",
		]);
		expect(continued?.find((entry) => entry.customType === "castro-handoff")?.details).toMatchObject({
			reason: "near-limit",
			limit: "castro-test has used 98% of its 5-hour limit",
		});
		expect(more).toBeUndefined();
	});

	test("comes once a limit has reset that a run held for with a large context", async ({ sandbox }) => {
		settle(sandbox, "[handoff]\nidle-threshold = 10_000\n");
		const model = scriptedModel(sandbox, [fiveHourLimit(2000), { text: HANDOFF }, { text: "Read all of it." }]);
		const agent = sandbox.startTerminal([...model.args, `Read this log:\n${LONG_LOG}`], { env: model.env });
		try {
			await agent.waitForScreen("On hold until", 60_000);
			await agent.waitForScreen("Read all of it.", 60_000);
		} finally {
			agent.dispose();
		}
		const [, continued] = sessions(sandbox.agentDir);
		expect(continued?.find((entry) => entry.customType === "castro-handoff")?.details).toMatchObject({
			reason: "held",
			account: "castro-test",
		});
		expect(kindsOf(continued, "castro-carry-on")).toHaveLength(1);
	});
});
