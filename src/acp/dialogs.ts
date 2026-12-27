// What the agent asks you, in an ACP client: Castro's questions in one form, a proposed edit in the client's permission
// prompt with its diff, and the dialogs of other extensions as either. A client without forms still gets every choice
// among a few answers, as a permission prompt; what takes typing is left without an answer there.
import type {
	ElicitationContentValue,
	ElicitationPropertySchema,
	ElicitationSchema,
	PermissionOption,
	ToolCallUpdate,
} from "@agentclientprotocol/sdk";
import type { RpcExtensionUIRequest } from "@earendil-works/pi-coding-agent";
import type { Question } from "../tui/form.ts";
import type { AcpAnswer, AcpRequest, GivenAnswer } from "./messages.ts";
import { questionsMarkdown, textContent } from "./tool-calls.ts";

/** How a session asks its client; each resolves with nothing when you leave it, or once what asked has stopped. */
export interface Asker {
	/** Whether the client has forms. */
	forms: boolean;
	form(
		message: string,
		schema: ElicitationSchema,
		toolCallId?: string,
	): Promise<Record<string, ElicitationContentValue> | undefined>;
	/** The id of the option you chose. */
	permission(toolCall: ToolCallUpdate, options: PermissionOption[]): Promise<string | undefined>;
}

type Dialog = Extract<RpcExtensionUIRequest, { method: "select" | "confirm" | "input" | "editor" }>;

export function isDialog(request: RpcExtensionUIRequest): request is Dialog {
	return ["select", "confirm", "input", "editor"].includes(request.method);
}

const answerField = (index: number) => `answer${index + 1}`;
const ownField = (index: number) => `own${index + 1}`;

/** The form of the agent's questions: each with its answers to pick from, and a line for your own words. */
export function questionsSchema(questions: readonly Question[]): ElicitationSchema {
	const properties: Record<string, ElicitationPropertySchema> = {};
	questions.forEach(({ name, asks, options, several }, index) => {
		const titled = options.map(({ label, about, recommended }, at) => ({
			const: String(at),
			title: `${label}${recommended ? " (recommended)" : ""}`,
			...(about ? { description: about } : {}),
		}));
		// A single question is the form's message already.
		const title = questions.length > 1 ? `${name}: ${asks}` : name;
		properties[answerField(index)] = several
			? { type: "array", title, items: { anyOf: titled } }
			: { type: "string", title, oneOf: titled };
		properties[ownField(index)] = { type: "string", title: "Or in your own words" };
	});
	return { type: "object", properties };
}

/** Your answers off the form, or undefined where a question has none. */
export function givenAnswers(
	questions: readonly Question[],
	content: Record<string, ElicitationContentValue>,
): GivenAnswer[] | undefined {
	const answers = questions.map(({ options }, index): GivenAnswer | undefined => {
		const own = String(content[ownField(index)] ?? "").trim();
		const chosen = [content[answerField(index)] ?? []].flat();
		const picked = chosen.flatMap((at) => options[Number(at)]?.label ?? []);
		return picked.length > 0 || own ? { picked, ...(own ? { own } : {}) } : undefined;
	});
	return answers.every((answer) => answer !== undefined) ? answers : undefined;
}

async function askQuestions(
	asker: Asker,
	{ toolCallId, questions }: Extract<AcpRequest, { ask: "questions" }>,
): Promise<AcpAnswer | undefined> {
	if (asker.forms) {
		const message = questions.length === 1 ? (questions[0] as Question).asks : "The agent asks you to decide";
		for (;;) {
			const content = await asker.form(message, questionsSchema(questions), toolCallId);
			if (!content) return undefined;
			const answers = givenAnswers(questions, content);
			// Sent with a question left out, it is asked again.
			if (answers) return { answers };
		}
	}
	// One prompt offers one choice, so several of one question are asked in the chat.
	if (questions.some((question) => question.several)) return { inChat: true };
	const answers: GivenAnswer[] = [];
	for (const question of questions) {
		const chosen = await asker.permission(
			{ toolCallId, title: question.asks, content: [textContent(questionsMarkdown([question]))] },
			[
				...question.options.map(
					({ label, recommended }, at): PermissionOption => ({
						optionId: String(at),
						name: `${label}${recommended ? " (recommended)" : ""}`,
						kind: "allow_once",
					}),
				),
				{ optionId: "own", name: "Answer in the chat", kind: "reject_once" },
			],
		);
		if (chosen === undefined) return undefined;
		if (chosen === "own") return { inChat: true };
		answers.push({ picked: [question.options[Number(chosen)]?.label ?? ""] });
	}
	return { answers };
}

async function askAboutEdit(
	asker: Asker,
	asking: string,
	{ toolCallId, path, before, after }: Extract<AcpRequest, { ask: "edit" }>,
): Promise<AcpAnswer | undefined> {
	const options: PermissionOption[] = [
		{ optionId: "accept", name: "Accept", kind: "allow_once" },
		{ optionId: "always", name: "Accept, and stop asking in this session", kind: "allow_always" },
		{ optionId: "reject", name: "Reject", kind: "reject_once" },
	];
	if (asker.forms) options.push({ optionId: "say", name: "Reject, and say why…", kind: "reject_once" });
	const chosen = await asker.permission(
		{
			toolCallId,
			title: asking,
			kind: "edit",
			locations: [{ path }],
			content: [{ type: "diff", path, oldText: before, newText: after }],
		},
		options,
	);
	switch (chosen) {
		case "accept":
			return { accepted: true };
		case "always":
			return { accepted: true, always: true };
		case "reject":
			return { rejected: "" };
		case "say": {
			const said = await asker.form("What should the agent do instead?", {
				type: "object",
				properties: { why: { type: "string", title: "Tell the agent" } },
			});
			return { rejected: String(said?.why ?? "") };
		}
		default:
			return undefined;
	}
}

/** Asks what Castro's agent asks through the client. */
export function askRequest(asker: Asker, asking: string, request: AcpRequest): Promise<AcpAnswer | undefined> {
	return request.ask === "questions" ? askQuestions(asker, request) : askAboutEdit(asker, asking, request);
}

/** Asks what another extension's dialog asks, resolving with pi's answer to it, or nothing for one you left. */
export async function askDialog(
	asker: Asker,
	dialog: Dialog,
): Promise<{ value: string } | { confirmed: boolean } | undefined> {
	const choose = async (title: string, said: string, options: PermissionOption[]) =>
		asker.permission({ toolCallId: dialog.id, title, ...(said ? { content: [textContent(said)] } : {}) }, options);
	switch (dialog.method) {
		case "confirm": {
			const chosen = await choose(dialog.title, dialog.message, [
				{ optionId: "yes", name: "Yes", kind: "allow_once" },
				{ optionId: "no", name: "No", kind: "reject_once" },
			]);
			return chosen === undefined ? undefined : { confirmed: chosen === "yes" };
		}
		case "select": {
			if (!asker.forms) {
				const chosen = await choose(
					dialog.title,
					"",
					dialog.options.map((name, at) => ({ optionId: String(at), name, kind: "allow_once" })),
				);
				const value = chosen === undefined ? undefined : dialog.options[Number(chosen)];
				return value === undefined ? undefined : { value };
			}
			const content = await asker.form(dialog.title, {
				type: "object",
				properties: {
					choice: {
						type: "string",
						title: "Choose one",
						oneOf: dialog.options.map((title, at) => ({ const: String(at), title })),
					},
				},
				required: ["choice"],
			});
			const value = dialog.options[Number(content?.choice)];
			return value === undefined ? undefined : { value };
		}
		default: {
			if (!asker.forms) return undefined;
			const hint = dialog.method === "input" ? dialog.placeholder : undefined;
			const prefill = dialog.method === "editor" ? dialog.prefill : undefined;
			const content = await asker.form(dialog.title, {
				type: "object",
				properties: {
					text: {
						type: "string",
						title: "Your answer",
						...(hint ? { description: hint } : {}),
						...(prefill ? { default: prefill } : {}),
					},
				},
			});
			return content ? { value: String(content.text ?? "") } : undefined;
		}
	}
}
