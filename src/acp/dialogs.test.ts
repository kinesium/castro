import type { ElicitationContentValue, PermissionOption } from "@agentclientprotocol/sdk";
import { describe, expect, test } from "vitest";
import type { Question } from "../tui/form.ts";
import { type Asker, askDialog, askRequest, givenAnswers } from "./dialogs.ts";

const questions: Question[] = [
	{ name: "Storage", asks: "Where?", options: [{ label: "SQLite" }, { label: "Postgres" }] },
	{
		name: "Checks",
		asks: "Which?",
		several: true,
		options: [{ label: "Lint" }, { label: "Tests" }, { label: "Types" }],
	},
];

/** A client that answers forms and permission prompts in turn, and keeps what it was offered. */
function asker(answers: { forms?: Record<string, ElicitationContentValue>[]; chosen?: string[] }) {
	const offered: PermissionOption[][] = [];
	const asked: Asker = {
		forms: answers.forms !== undefined,
		form: async () => answers.forms?.shift(),
		permission: async (_call, options) => {
			offered.push(options);
			return answers.chosen?.shift();
		},
	};
	return { asked, offered };
}

describe("the agent's questions", () => {
	test("take picks, several of them, and your own words", () => {
		expect(givenAnswers(questions, { answer1: "1", answer2: ["0", "2"], own2: " and docs " })).toEqual([
			{ picked: ["Postgres"] },
			{ picked: ["Lint", "Types"], own: "and docs" },
		]);
		expect(givenAnswers(questions, { answer1: "1", own2: " " })).toBeUndefined();
	});

	test("are asked again when one was left out", async () => {
		const { asked } = asker({ forms: [{ answer1: "0" }, { answer1: "0", answer2: ["1"] }] });
		expect(await askRequest(asked, "", { ask: "questions", toolCallId: "1", questions })).toEqual({
			answers: [{ picked: ["SQLite"] }, { picked: ["Tests"] }],
		});
	});

	test("without forms are asked one by one, or in the chat where one prompt cannot", async () => {
		const [single] = questions as [Question];
		const { asked, offered } = asker({ chosen: ["1", "own"] });
		const request = { ask: "questions" as const, toolCallId: "1", questions: [single] };
		expect(await askRequest(asked, "", request)).toEqual({ answers: [{ picked: ["Postgres"] }] });
		expect(offered[0]?.map(({ name }) => name)).toEqual(["SQLite", "Postgres", "Answer in the chat"]);
		expect(await askRequest(asked, "", request)).toEqual({ inChat: true });
		expect(await askRequest(asked, "", { ...request, questions })).toEqual({ inChat: true });
		expect(await askRequest(asked, "", request)).toBeUndefined();
	});
});

test("a dialog left without an answer, or one the client cannot ask, is no answer", async () => {
	const confirm = { type: "extension_ui_request", id: "1", method: "confirm", title: "Go?", message: "" } as const;
	expect(await askDialog(asker({ chosen: ["no"] }).asked, confirm)).toEqual({ confirmed: false });
	expect(await askDialog(asker({}).asked, confirm)).toBeUndefined();
	const input = { type: "extension_ui_request", id: "2", method: "input", title: "Name?" } as const;
	expect(await askDialog(asker({}).asked, input)).toBeUndefined();
	expect(await askDialog(asker({ forms: [{ text: "Ada" }] }).asked, input)).toEqual({ value: "Ada" });
});
