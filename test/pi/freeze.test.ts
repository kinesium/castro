// Frozen sessions with the built castro (the spec's "Frozen sessions"): one stays whole past the size it would hand off
// at, and its prompt cache is read again and again until you unfreeze it.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { settingsFile } from "../../src/settings.ts";
import { AGENT_READY, STARTUP_MS } from "../support/sandbox.ts";
import { sessions } from "./account-sessions.ts";
import { test } from "./fixtures.ts";
import { scriptedModel } from "./scripted-model.ts";

const LONG_LOG = Array.from({ length: 2000 }, (_, i) => `Line ${i} of the harbor's log`).join("\n");

interface UsageEntry {
	type: string;
	note?: string;
	usage: { input: number; cacheRead: number; cacheWrite: number };
}

describe("a frozen session", () => {
	test("stays whole and has its prompt cache kept until you unfreeze it", async ({ sandbox }) => {
		mkdirSync(join(sandbox.home, ".castro"), { recursive: true });
		writeFileSync(settingsFile(sandbox.home), "[handoff]\nthreshold = 10_000\n");
		const model = scriptedModel(sandbox, Array(30).fill({ text: "The harbor is quiet." }));
		// The scripted provider never says that a cache is a long one, so Castro asks each time the short one has ended.
		const agent = sandbox.startTerminal([...model.args], { env: { ...model.env, CASTRO_TEST_CACHE: "1,60" } });
		const reads = () =>
			sessions(sandbox.agentDir)
				.flat()
				.filter(
					(entry) => entry.type === "usage" && (entry as UsageEntry).note === "frozen",
				) as unknown as UsageEntry[];
		try {
			await agent.waitForScreen(AGENT_READY, STARTUP_MS);
			agent.write("/freeze\r");
			await agent.waitForScreen("Frozen until you say /freeze again or quit: its context stays whole");
			agent.write(`\x1b[200~${LONG_LOG}\x1b[201~`);
			agent.write("\r");
			await agent.waitForScreen("The harbor is quiet.", 30_000);
			await expect.poll(() => reads().length, { timeout: 20_000 }).toBeGreaterThan(2);
			await agent.waitForScreen(/work {2}frozen/);
			// Each reads the last request whole, and writes nothing new.
			for (const { usage } of reads()) expect(usage).toMatchObject({ input: 0, cacheWrite: 0 });
			expect(reads()[0]?.usage.cacheRead).toBeGreaterThan(10_000);

			agent.write("/freeze\r");
			await agent.waitForScreen("No longer frozen");
			const kept = reads().length;
			await new Promise((resolve) => setTimeout(resolve, 2500));
			expect(reads()).toHaveLength(kept);
			expect(sessions(sandbox.agentDir)).toHaveLength(1);
		} finally {
			agent.dispose();
		}
	});
});
