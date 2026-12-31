import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { asked, settled } from "./prompt-cache.ts";

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: 1 });
const model = (more: Partial<AssistantMessage>, ...calls: string[]) =>
	({
		role: "assistant",
		content: calls.map((id) => ({ type: "toolCall", id, name: "bash", arguments: {} })),
		stopReason: calls.length > 0 ? "toolUse" : "stop",
		...more,
	}) as AssistantMessage;
const result = (toolCallId: string) => ({ role: "toolResult", toolCallId, content: [] }) as unknown as Message;

describe("what a side question is asked after", () => {
	it("is the whole conversation while nothing in it is open", () => {
		const all = [user("Go"), model({}, "a", "b"), result("b"), result("a"), model({}), user("And now?")];
		expect(settled(all)).toEqual(all);
	});

	it("is without the calls that still wait for a result", () => {
		const before = [user("Go"), model({}, "a"), result("a")];
		expect(settled([...before, model({}, "b", "c"), result("b")])).toEqual(before);
	});

	it("keeps what came after an answer that broke off, which pi leaves out itself", () => {
		const all = [user("Go"), model({ stopReason: "aborted" }, "a"), user("Again"), model({}, "b"), result("b")];
		expect(settled(all)).toEqual(all);
		expect(settled([user("Go"), model({ stopReason: "error" })])).toHaveLength(2);
	});
});

describe("what the last request was, as the session's file tells", () => {
	it("is the conversation without the model's answer to it", () => {
		const before = [user("Go"), model({}, "a"), result("a")];
		expect(asked([...before, model({})])).toEqual(before);
		expect(asked(before)).toEqual(before);
		expect(asked([model({})])).toEqual([]);
	});
});
