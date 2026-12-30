import { describe, expect, it } from "vitest";
import { estimateTokens } from "../tokens.ts";
import { ago, BRIEFING_TOKEN_CAP, renderBriefing } from "./briefing.ts";
import { emptyDigest } from "./session-facts.ts";
import type { IndexedSession } from "./session-index.ts";

const NOW = Date.UTC(2026, 11, 5, 12);
const HOUR = 3_600_000;

function session(id: string, active: number, line: string, tasks: string[] = []): IndexedSession {
	return { file: `/s/${id}.jsonl`, id, project: "/p", active, digest: { ...emptyDigest(), line, tasks } };
}

describe("a briefing", () => {
	it("names the latest sessions that did something, each with its task", () => {
		const sessions = [
			session("01a1639c-ebb9-765d-80eb-8add417b1888", NOW - HOUR, "Fixed the login form", ["fix-login"]),
			session("01a15f00-aaaa-7000-8000-000000000000", NOW - 26 * HOUR, "Looked into the cart"),
		];
		expect(renderBriefing({ project: "shop", sessions, now: NOW })).toBe(
			[
				"The latest sessions of the project shop that did something, by id, which the history tool reads:",
				"- 1h ago, fix-login: Fixed the login form (01a1639c-ebb9)",
				"- yesterday: Looked into the cart (01a15f00-aaaa)",
			].join("\n"),
		);
	});

	it("is nothing for a project with nothing to tell of", () => {
		expect(renderBriefing({ project: "shop", sessions: [], now: NOW })).toBe("");
	});

	it("stays under its cap, dropping the oldest sessions first", () => {
		const long = "A line as long as a line may be, which the agent kept current as it worked on the task".repeat(2);
		const text = renderBriefing({
			project: "shop",
			sessions: Array.from({ length: 20 }, (_, i) =>
				session(`0000000${i}-0000-7000-8000-000000000000`, NOW - i * HOUR, long),
			),
			now: NOW,
		});
		expect(estimateTokens(text)).toBeLessThanOrEqual(BRIEFING_TOKEN_CAP);
		expect(text).toContain("(00000000-0000)");
	});

	it("says how long ago in a word or two", () => {
		expect(ago(NOW - 20_000, NOW)).toBe("just now");
		expect(ago(NOW - 5 * 60_000, NOW)).toBe("5m ago");
		expect(ago(NOW - 3 * HOUR, NOW)).toBe("3h ago");
		expect(ago(NOW - 30 * HOUR, NOW)).toBe("yesterday");
		expect(ago(NOW - 4 * 24 * HOUR, NOW)).toBe("4d ago");
		expect(ago(NOW - 21 * 24 * HOUR, NOW)).toBe("3w ago");
	});
});
