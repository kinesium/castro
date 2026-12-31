// What the session sent its model last, with its prompt and tools, for what asks the model beside the work, as a side
// question does, or reads the prompt cache to keep it: the provider still has the very same in its cache.
import type { Message } from "@earendil-works/pi-ai";
import { convertToLlm, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";

type SessionMessage = Parameters<typeof convertToLlm>[0][number];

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

/** A conversation up to what the model answered last, as it was asked for that. */
export function asked(messages: readonly Message[]): Message[] {
	const last = messages.findLastIndex(({ role }) => role !== "assistant");
	return messages.slice(0, last + 1);
}

export class LastSent {
	/** The messages of the last request, and those that came since. */
	#sent: SessionMessage[] = [];
	#since: SessionMessage[] = [];

	constructor(pi: ExtensionAPI) {
		pi.on("session_start", () => {
			[this.#sent, this.#since] = [[], []];
		});
		pi.on("context_with_system", (event) => {
			[this.#sent, this.#since] = [[...event.messages], []];
		});
		pi.on("message_end", (event) => {
			this.#since.push(event.message);
		});
	}

	/** The conversation as the provider has it, or as the session's file does where nothing was sent since it opened. */
	conversation(ctx: ExtensionContext): Message[] {
		return settled(this.#sent.length > 0 ? convertToLlm([...this.#sent, ...this.#since]) : this.#kept(ctx));
	}

	/** The last request again, which reads all of the prompt cache and adds nothing to it. */
	request(ctx: ExtensionContext): Message[] {
		return this.#sent.length > 0 ? convertToLlm(this.#sent) : asked(this.#kept(ctx));
	}

	#kept(ctx: ExtensionContext): Message[] {
		return convertToLlm(ctx.sessionManager.buildSessionProjection().messages);
	}
}
