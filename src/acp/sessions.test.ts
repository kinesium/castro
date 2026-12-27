import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { emptyDigest } from "../history/session-facts.ts";
import type { IndexedSession } from "../history/session-index.ts";
import { chainWith, entriesOf, sessionChains, sessionPage } from "./sessions.ts";

function session(id: string, active: number, before?: { parent: string; from: string }): IndexedSession {
	return {
		file: `/sessions/${id}.jsonl`,
		id,
		project: "/project",
		active,
		digest: {
			...emptyDigest(),
			id,
			cwd: "/work",
			name: `Session ${id}`,
			...(before ? { parent: `/sessions/${before.parent}.jsonl`, from: before.from } : {}),
		},
	};
}

describe("sessions with those that continue them", () => {
	const sessions = [
		session("c", 30, { parent: "b", from: "b" }),
		session("a", 10),
		session("b", 20, { parent: "a", from: "a" }),
		// Forked from b, whose handoff from a it has a copy of, and so a session of its own.
		session("fork", 25, { parent: "b", from: "a" }),
		// Its parent's file is gone.
		session("orphan", 5, { parent: "gone", from: "gone" }),
	];
	const chains = sessionChains(sessions);

	test("are one, and a fork or one whose start is gone is its own", () => {
		expect(chains.map((chain) => chain.map(({ id }) => id)).sort()).toEqual([["a", "b", "c"], ["fork"], ["orphan"]]);
		expect(chainWith(chains, "b")?.[0].id).toBe("a");
	});

	test("are listed by the first one's id, with the latest's title", () => {
		const { sessions: listed } = sessionPage(chains, { cwd: "/work" });
		expect(listed.map(({ sessionId, title }) => [sessionId, title])).toEqual([
			["a", "Session c"],
			["fork", "Session fork"],
			["orphan", "Session orphan"],
		]);
		expect(sessionPage(chains, { cwd: "/elsewhere" }).sessions).toEqual([]);
		expect(sessionPage(chains, { cursor: "25" }).sessions.map(({ sessionId }) => sessionId)).toEqual(["orphan"]);
		expect(() => sessionPage(chains, { cursor: "x" })).toThrow();
	});
});

test("a session's entries leave out a branch it left, and the exchange its handoff copied", () => {
	const file = join(mkdtempSync(join(tmpdir(), "castro-acp-")), "session.jsonl");
	const message = (id: string, parentId: string, role: string, totalTokens?: number) => ({
		type: "message",
		id,
		parentId,
		message: { role, content: id, ...(totalTokens === undefined ? {} : { usage: { totalTokens } }) },
	});
	const entries = [
		{ type: "session", id: "s" },
		{ type: "custom_message", id: "handoff", parentId: null, customType: "castro-handoff" },
		message("copied question", "handoff", "user"),
		message("copied answer", "copied question", "assistant", 0),
		message("question", "copied answer", "user"),
		message("left", "question", "assistant", 5),
		message("answer", "question", "assistant", 5),
	];
	writeFileSync(file, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n{"cut`);
	expect(entriesOf(file).map((entry) => entry.id)).toEqual(["handoff", "question", "answer"]);
});
