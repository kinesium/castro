// /btw: a question beside the conversation (the spec's "Side questions"). The session's model answers it from what it
// knows, also while the agent works, and neither the question nor the answer enters the session. It is asked with the
// very messages and tools the session sent last, which the provider still has in its cache, so it costs little more
// than its answer.
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import {
	convertToLlm,
	type ExtensionAPI,
	type ExtensionCommandContext,
	getMarkdownTheme,
} from "@earendil-works/pi-coding-agent";
import { SideView } from "../tui/side-view.ts";
import { rising, SHEET, sheetHeight, sheetPaint, showOwnOverlay } from "./own-overlays.ts";
import { limitsModel, sessionModel } from "./routed-model.ts";

type SessionMessage = Parameters<typeof convertToLlm>[0][number];

const asking = (question: string): string => `<side-question>
${question}
</side-question>

The user asks this beside your work. Neither the question nor your answer stays in the conversation, and the work goes on as if it had not been asked. Answer from what you know already, in a few sentences unless it needs more. You cannot use tools here: where the answer needs one, say what you would look up.`;

/** A conversation without the step that goes on: the model's last calls, while one of them has no result yet, as while a
 * tool runs. What broke off before is left out by pi as it sends the rest. */
export function settled(messages: readonly Message[]): Message[] {
	const last = messages.findLastIndex(({ role }) => role === "assistant");
	const answer = messages[last];
	if (answer?.role !== "assistant" || answer.stopReason === "error" || answer.stopReason === "aborted")
		return [...messages];
	const results = messages.slice(last).flatMap((each) => (each.role === "toolResult" ? [each.toolCallId] : []));
	const isOpen = answer.content.some((part) => part.type === "toolCall" && !results.includes(part.id));
	return isOpen ? messages.slice(0, last) : [...messages];
}

const textOf = ({ content }: AssistantMessage): string =>
	content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");

export function sideQuestions(pi: ExtensionAPI): void {
	/** What the session sent last, with its prompt and tools, and what came since. */
	let sent: SessionMessage[] = [];
	let since: SessionMessage[] = [];

	pi.on("session_start", () => {
		[sent, since] = [[], []];
	});
	pi.on("context_with_system", (event) => {
		[sent, since] = [[...event.messages], []];
	});
	pi.on("message_end", (event) => {
		since.push(event.message);
	});

	/** The conversation as the provider has it, or as the session's file does where nothing was sent since it opened. */
	const conversation = (ctx: ExtensionCommandContext): Message[] =>
		settled(convertToLlm(sent.length > 0 ? [...sent, ...since] : ctx.sessionManager.buildSessionProjection().messages));

	/** Asks what the last of the questions is, after the ones before it with their answers. */
	const ask = async (
		ctx: ExtensionCommandContext,
		thread: readonly { question: string; answer: string }[],
		onText: (text: string) => void,
		signal: AbortSignal,
	): Promise<void> => {
		const model = limitsModel(ctx) ?? sessionModel(ctx);
		if (!model) throw new Error("The session has no model yet: /login adds an account");
		const timestamp = Date.now();
		const beside = thread.flatMap(({ question, answer }): Message[] => [
			{ role: "user", content: [{ type: "text", text: asking(question) }], timestamp },
			// Said again as words of the user's side, since an answer of the model's own carries more than its text.
			...(answer
				? [{ role: "user" as const, content: [{ type: "text" as const, text: `You answered: ${answer}` }], timestamp }]
				: []),
		]);
		const stream = ctx.modelRegistry.streamSimple(
			model,
			{ messages: [...conversation(ctx), ...beside] },
			{
				signal,
				sessionId: ctx.sessionManager.getSessionId(),
				...(ctx.thinkingLevel && ctx.thinkingLevel !== "off" ? { reasoning: ctx.thinkingLevel } : {}),
			},
		);
		for await (const event of stream) if (event.type === "text_delta") onText(event.delta);
		const answer = await stream.result();
		pi.appendUsage({ kind: "side question", provider: answer.provider, model: answer.model, usage: answer.usage });
		if (signal.aborted) return;
		if (answer.stopReason === "error") throw new Error(answer.errorMessage ?? "The model gave no answer");
		if (!textOf(answer).trim()) throw new Error("It would have to look that up; ask it in the conversation");
	};

	pi.registerCommand("btw", {
		description: "Ask something beside the conversation, also while the agent works; it stays out of the session",
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("/btw is for an agent in a terminal.", "warning");
				return;
			}
			await showOwnOverlay(() =>
				ctx.ui.custom<void>(
					(tui, _theme, _keybindings, done) =>
						rising(
							tui,
							new SideView({
								question: args.trim(),
								ask: (thread, onText, signal) => ask(ctx, thread, onText, signal),
								highlight: (code, lang) => getMarkdownTheme().highlightCode?.(code, lang) ?? code.split("\n"),
								paint: sheetPaint,
								requestRender: () => tui.requestRender(),
								height: () => sheetHeight(tui.terminal.rows, 12),
								close: () => done(),
							}),
						),
					SHEET,
				),
			);
		},
	});
}
