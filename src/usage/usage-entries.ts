// What a session's entries say was used of a model: each answer of the agent's, with pi's own count of its tokens and
// cost, and what else asks a model for the session, such as keeping its prompt cache warm, a scout or a side question,
// which pi and Castro write as entries of usage, and the summaries of compaction and of branches.
import { isObject, timeOf } from "../history/session-facts.ts";

export interface Tokens {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
}

/** What one request used. */
export interface Used extends Tokens {
	time: number;
	/** pi's id of the provider, which is an account's own. */
	provider: string;
	model: string;
	/** In dollars at the provider's prices for its API, which a subscription does not pay. */
	cost: number;
}

const numberOf = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
const textOf = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/**
 * What an entry says was used, if it tells of a request that was answered. A summary does not say which model wrote it,
 * so it counts as the model's that answered last.
 */
export function usedBy(entry: unknown, last?: Pick<Used, "provider" | "model">): Used | undefined {
	if (!isObject(entry)) return undefined;
	let from = entry;
	if (entry.type === "message") {
		if (!isObject(entry.message) || entry.message.role !== "assistant") return undefined;
		from = entry.message;
	} else if (entry.type !== "usage" && entry.type !== "compaction" && entry.type !== "branch_summary") {
		return undefined;
	}
	const { usage } = from;
	const time = timeOf(entry.timestamp);
	const provider = textOf(from.provider) ?? last?.provider;
	const model = textOf(from.responseModel) ?? textOf(from.model) ?? last?.model;
	if (!isObject(usage) || time === undefined || !provider || !model) return undefined;
	const used: Used = {
		time,
		provider,
		model,
		input: numberOf(usage.input),
		output: numberOf(usage.output),
		cacheRead: numberOf(usage.cacheRead),
		cacheWrite: numberOf(usage.cacheWrite),
		cost: numberOf(isObject(usage.cost) ? usage.cost.total : undefined),
	};
	const isNothing = used.input + used.output + used.cacheRead + used.cacheWrite + used.cost === 0;
	return isNothing ? undefined : used;
}
