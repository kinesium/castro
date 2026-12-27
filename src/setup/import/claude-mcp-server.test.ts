// biome-ignore-all lint/suspicious/noTemplateCurlyInString: these are the variables in the servers' values.
import { describe, expect, it } from "vitest";
// pi's own reading of the values, which it keeps to itself: a pi that changes it fails here.
import { resolveConfigValueOrThrow } from "../../../node_modules/@earendil-works/pi-coding-agent/dist/core/resolve-config-value.js";
import { serverFromClaude } from "./claude-mcp-server.ts";

function imported(server: Record<string, unknown>): Record<string, unknown> {
	const result = serverFromClaude(server);
	if ("why" in result) throw new Error(`Left out: ${result.why}`);
	return result.config;
}

const why = (server: Record<string, unknown>) => {
	const result = serverFromClaude(server);
	return "why" in result ? result.why : undefined;
};

describe("a Claude Code MCP server as pi's", () => {
	it.each([
		["a plain value", "secret", "secret"],
		["a dollar in front of a name", "pa$word", "pa$word"],
		["two dollars", "pa$$word$", "pa$$word$"],
		["an exclamation mark in front", "!echo run", "!echo run"],
		["a dollar and an exclamation mark", "$!x", "$!x"],
		["a variable", "Bearer ${TOKEN}", "Bearer t0k"],
		["a variable after a dollar", "$${TOKEN}", "$t0k"],
		["braces around no name", "${not a name}", "${not a name}"],
		["braces that never close", "${TOKEN", "${TOKEN"],
	])("has pi read %s as Claude Code does", (_what, value, read) => {
		const { env } = imported({ command: "s", env: { VALUE: value } }) as { env: { VALUE: string } };
		const { headers } = imported({ type: "http", url: "https://x/mcp", headers: { "X-Value": value } }) as {
			headers: { "X-Value": string };
		};
		for (const written of [env.VALUE, headers["X-Value"]]) {
			expect(resolveConfigValueOrThrow(written, "value", { TOKEN: "t0k" })).toBe(read);
		}
	});

	it("has timeout in seconds and OAuth scopes under pi's name", () => {
		expect(
			imported({
				type: "http",
				url: "https://x/mcp",
				timeout: 60_000,
				oauth: { clientId: "c", scopes: "read write" },
			}),
		).toEqual({ type: "http", url: "https://x/mcp", timeout: 60, oauth: { clientId: "c", scope: "read write" } });
	});

	it("is left as it is where both read it alike", () => {
		const server = { type: "stdio", command: "npx", args: ["-y", "docs-mcp", "$HOME"], env: { KEY: "${KEY}" } };
		expect(JSON.stringify(imported(server))).toBe(JSON.stringify(server));
	});

	it("is left out where pi cannot run it, saying why without the values", () => {
		expect(why({ type: "sse", url: "https://x/sse" })).toContain("SSE");
		expect(why({ type: "ws", url: "wss://x" })).toContain("WebSockets");
		expect(why({ type: "http", url: "https://x/mcp", headersHelper: "/bin/token" })).toContain("headersHelper");
		expect(why({ type: "http", url: "${BASE:-https://x}/mcp" })).toBe(
			"${BASE} is in its url, and pi fills in variables only in env and headers",
		);
		expect(why({ command: "s", args: ["--key", "${KEY}"] })).toContain("${KEY} is in its args");
		expect(why({ command: "s", env: { KEY: "${KEY:-hunter2}" } })).toBe(
			"${KEY} has a default in its env, and pi's variables have none",
		);
	});
});
