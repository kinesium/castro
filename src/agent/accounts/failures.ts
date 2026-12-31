// Why a request of the session's failed, from its last answer: the limit its account hit, or else whether the provider
// refused it. In every mode, an answer that failed at a limit says what ran out and when it resets, in words pi
// does not retry, so pi does not ask a spent account again and again; the provider's own words go to Castro's log.
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { log } from "../../log.ts";
import { type LimitHit, limitCause, limitHit, limitText } from "../../usage/limit-hits.ts";
import { recordLimitHit } from "../usage-tracking.ts";
import type { AccountsRuntime } from "./accounts-extension.ts";

/** A limit a failed answer's account hit. */
export interface Hit {
	limit: LimitHit;
	/** What ran out: work-claude hit its 5-hour limit. */
	cause: string;
	/** The same with when it resets, as the failed answer says it. */
	text: string;
}

export interface Failure {
	/** The answer, by when it was made, which tells it apart in the session. */
	message: AssistantMessage;
	/** The provider that answered: the account's, or under a virtual model, the one its request went to. */
	provider: string;
	/** The account's name, as you see it. */
	account: string;
	/** Whether the provider refused the request, rather than nobody getting it, or the answer breaking off. */
	isRefused: boolean;
	hit?: Hit;
}

const shared: {
	/** The status and headers of the response to the request under way, which a failed answer is told by. */
	response?: { status: number; headers: Record<string, string> };
	failure?: Failure;
} = {};

/** Why the session's last answer failed, where it did and nothing has been answered since. */
export function lastFailure(ctx: ExtensionContext): (Failure & { entryId: string }) | undefined {
	const { failure } = shared;
	if (!failure) return undefined;
	const branch = ctx.sessionManager.getBranch();
	for (let index = branch.length - 1; index >= 0; index--) {
		const entry = branch[index];
		if (entry?.type !== "message" || entry.message.role !== "assistant") continue;
		const { stopReason, timestamp } = entry.message;
		const isIt = stopReason === "error" && timestamp === failure.message.timestamp;
		return isIt ? { ...failure, entryId: entry.id } : undefined;
	}
	return undefined;
}

/** Tells why each answer that fails did. */
export function tellFailures(runtime: AccountsRuntime): void {
	const { pi } = runtime;

	// Each turn makes one request, a retry too, whose response comes before its answer ends.
	pi.on("turn_start", () => {
		shared.response = undefined;
	});

	pi.on("after_provider_response", (event) => {
		shared.response = { status: event.status, headers: event.headers };
	});

	pi.on("message_end", (event) => {
		const { message } = event;
		if (message.role !== "assistant") return undefined;
		const { response } = shared;
		shared.response = undefined;
		shared.failure = undefined;
		if (message.stopReason !== "error") return undefined;
		const account = runtime.state.entry(message.provider)?.name ?? message.provider;
		const isRefused = response !== undefined && response.status >= 400;
		const failure: Failure = { message, provider: message.provider, account, isRefused };
		shared.failure = failure;
		const now = Date.now();
		const limit = limitHit({ ...response, errorMessage: message.errorMessage ?? "", model: message.model, now });
		if (!limit) return undefined;
		const text = limitText(account, limit, now);
		log("accounts", `${text}; the provider said: ${message.errorMessage ?? "nothing"}`);
		recordLimitHit(message.provider, limit);
		failure.hit = { limit, cause: limitCause(account, limit), text };
		return { message: { ...message, errorMessage: text } };
	});

	pi.on("session_shutdown", () => {
		shared.response = undefined;
		shared.failure = undefined;
	});
}
