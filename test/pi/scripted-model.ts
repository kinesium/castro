import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { JsonObject } from "@earendil-works/pi-ai";
import type { CastroSandbox } from "../support/sandbox.ts";

export const TEST_EXTENSION = fileURLToPath(new URL("./test-extension.ts", import.meta.url));

/** One reply of the scripted model: thinking, text and tool calls, or an error with the response it came in. */
export interface ScriptStep {
	thinking?: string;
	text?: string;
	toolCalls?: { name: string; arguments: JsonObject }[];
	/** The headers of the response it comes in, as those that tell an account's limits. */
	headers?: Record<string, string>;
	error?: { message: string; status?: number; headers?: Record<string, string> };
	/** Answers with what it was sent: the role of each message, and the last one's text. */
	tellsContext?: boolean;
}

/** A request refused as Anthropic refuses one past a subscription's 5-hour limit, which resets in so many ms. */
export function fiveHourLimit(resetsIn = 2 * 3_600_000): ScriptStep {
	return {
		error: {
			message:
				'429 {"type":"error","error":{"type":"rate_limit_error","message":"This request would exceed your account\'s rate limit. Please try again later."}}',
			status: 429,
			headers: {
				"anthropic-ratelimit-unified-status": "rejected",
				"anthropic-ratelimit-unified-representative-claim": "five_hour",
				"anthropic-ratelimit-unified-reset": String(Math.floor((Date.now() + resetsIn) / 1000)),
				"retry-after": String(Math.ceil(resetsIn / 1000)),
			},
		},
	};
}

/**
 * The arguments and environment that make castro answer with pi's scripted test model, one step per model call.
 *
 * It stores a key for the model's provider, as a login would, because pi restores a session's model only when its
 * provider has credentials as the session starts: the scripted provider's own resolve only in a check pi runs in the
 * background, so a castro that continues a session, as after /restart, would race it and, when slow, start without a
 * model.
 */
export function scriptedModel(
	sandbox: CastroSandbox,
	steps: ScriptStep[],
): { args: string[]; env: Record<string, string> } {
	const scriptPath = join(sandbox.root, "script.json");
	writeFileSync(scriptPath, JSON.stringify(steps));
	const auth = join(sandbox.agentDir, "auth.json");
	const stored = existsSync(auth) ? (JSON.parse(readFileSync(auth, "utf8")) as Record<string, unknown>) : {};
	mkdirSync(sandbox.agentDir, { recursive: true });
	writeFileSync(auth, JSON.stringify({ ...stored, "castro-test": { type: "api_key", key: "scripted" } }));
	return {
		args: ["-e", TEST_EXTENSION, "--model", "castro-test/scripted"],
		env: { CASTRO_TEST_SCRIPT: scriptPath },
	};
}

/** The system prompts the system-prompt probe recorded, one for each run, as each run's first turn saw it. */
export function systemPrompts(results: string): string[] {
	return readFileSync(results, "utf8")
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as { probe: string; systemPrompt?: string })
		.filter((result) => result.probe === "system-prompt")
		.map((result) => result.systemPrompt ?? "");
}
