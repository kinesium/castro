// /freeze (the spec's "Frozen sessions"): a session you come back to again and again stays as it is until you unfreeze or
// quit it. It never hands off by itself, and Castro keeps its prompt cache warm, by sending the last request again for a
// single token: shortly before the cache would expire, that reads it, which costs little and has it last anew. The cache
// is the provider's that lasts longest. One that is in the short one is moved as that has just expired, since before, the
// same request is answered from there and writes nothing. pi's own warming ends after half an hour, and rests meanwhile.
// A run in between keeps the cache itself, as its requests go to the same one.
import {
	type Api,
	calculateCost,
	getCacheWarmingDelayMs,
	getCacheWarmingRequestOptions,
	getPromptCacheTtlMs,
	isCacheWarmingReplayable,
	type Model,
	type Usage,
} from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { log } from "../log.ts";
import { accountNameOf } from "./accounts/known-accounts.ts";
import { setForThisProcess } from "./environment.ts";
import type { LastSent } from "./prompt-cache.ts";
import { limitsModel, sessionModel } from "./routed-model.ts";
import { FREEZE_STATUS } from "./statuses.ts";
import { hasSubscription } from "./usage-tracking.ts";

/** The session entries that keep whether it is frozen. */
const FROZEN_ENTRY = "castro-frozen";
/** What says of a usage entry that it kept a frozen session warm. */
const FROZEN_NOTE = "frozen";
/** How pi is told which of a provider's caches requests go to. */
const RETENTION = "PI_CACHE_RETENTION";
/** How long after a refused or failed request the next one is tried, as long as it is in time. */
const AGAIN_MS = 2 * 60_000;
/** How much later than it ends the short cache is taken to be gone, as a share of its lifetime. */
const GONE_AFTER = 0.05;
const HOUR = 60 * 60_000;

let frozen = false;

/** Whether the session is frozen, and so hands off nothing by itself. */
export function isFrozen(): boolean {
	return frozen;
}

/** The provider's cache of a session: until when it lasts, and whether it is the one that lasts longest. */
export interface Cached {
	until: number;
	isLong: boolean;
}

/**
 * What a model's provider still has of a session, as its entries tell: from the last request that used its cache on, for
 * as long as the one lasts that was written last, since one that only reads it leaves it where it is. Another model's
 * cache, as before you moved the session to another account, is none for it.
 */
export function cachedOf(entries: readonly SessionEntry[], model: Model<Api>): Cached | undefined {
	let used: number | undefined;
	for (const entry of entries.toReversed()) {
		const message = entry.type === "message" && entry.message.role === "assistant" ? entry.message : undefined;
		const warmed = entry.type === "usage" && entry.kind === "cache_warm" ? entry : undefined;
		const usage = message?.usage ?? warmed?.usage;
		if (!usage || usage.cacheRead + usage.cacheWrite === 0) continue;
		if ((message ?? warmed)?.provider !== model.provider || (message && message.model !== model.id)) return undefined;
		// It lasts from the request on, which an answer is a while after.
		used ??= message?.timestamp ?? Date.parse(entry.timestamp);
		if (usage.cacheWrite === 0) continue;
		const isLong = (usage.cacheWrite1h ?? 0) > 0;
		const lasts = getPromptCacheTtlMs(model, { cacheRetention: isLong ? "long" : "short" });
		return lasts === undefined ? undefined : { until: used + lasts, isLong };
	}
	return undefined;
}

function priceOf(model: Model<Api>, used: Partial<Usage>): number {
	const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
	return calculateCost(model, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, ...used, cost })
		.total;
}

const dollars = (price: number): string => (price < 0.01 ? "less than $0.01" : `$${price.toFixed(2)}`);
const thousands = (tokens: number): string => `${Math.max(1, Math.round(tokens / 1000))}k`;

/** What keeping so many tokens warm costs, against coming back to a cold cache, at the provider's prices for its API. */
export function costText(model: Model<Api>, tokens: number, isLong: boolean): string {
	const lasts = getPromptCacheTtlMs(model, { cacheRetention: "long" });
	const every = lasts === undefined ? undefined : getCacheWarmingDelayMs(lasts);
	if (lasts === undefined || every === undefined) return "";
	const isWritten = model.cost.cacheWrite > 0;
	const move = priceOf(model, isWritten ? { cacheWrite: tokens, cacheWrite1h: tokens } : { input: tokens });
	const hourly = (priceOf(model, { cacheRead: tokens, output: 1 }) * HOUR) / every;
	const cold = priceOf(model, isWritten ? { cacheWrite: tokens } : { input: tokens });
	const size = `its ${thousands(tokens)} tokens`;
	const kept = isLong
		? `Keeping ${size} takes ${dollars(hourly)} an hour`
		: `Moving ${size} to the ${Math.round(lasts / HOUR)}-hour cache takes ${dollars(move)} once, and keeping them ${dollars(hourly)} an hour`;
	return `${kept}, at API prices; coming back to a cold one would take ${dollars(cold)} each time.`;
}

/** What keeping the session warm took since it was frozen. */
export function keptText(entries: readonly SessionEntry[]): string {
	const since = entries.findLastIndex((entry) => entry.type === "custom" && entry.customType === FROZEN_ENTRY);
	const kept = entries
		.slice(since + 1)
		.flatMap((entry) => (entry.type === "usage" && entry.note === FROZEN_NOTE ? [entry.usage] : []));
	if (kept.length === 0) return "";
	const cost = kept.reduce((sum, usage) => sum + usage.cost.total, 0);
	return `Keeping it warm took ${dollars(cost)} at API prices.`;
}

export function frozenSessions(pi: ExtensionAPI, lastSent: LastSent): void {
	let latest: ExtensionContext | undefined;
	let timer: NodeJS.Timeout | undefined;
	let reading: AbortController | undefined;
	/** Whether there is a cache that Castro keeps, which pi needs not keep as well. */
	let isKept = false;
	const yours = process.env[RETENTION];

	const modelOf = (ctx: ExtensionContext) => limitsModel(ctx) ?? sessionModel(ctx);
	const optionsOf = (ctx: ExtensionContext) => ({
		cacheRetention: "long" as const,
		sessionId: ctx.sessionManager.getSessionId(),
		...(ctx.thinkingLevel && ctx.thinkingLevel !== "off" ? { reasoning: ctx.thinkingLevel } : {}),
	});

	/** How long the cache lasts that a session of a model's is moved to, if Castro can keep it there. */
	const longest = (ctx: ExtensionContext, model: Model<Api>): number | undefined =>
		isCacheWarmingReplayable(model, optionsOf(ctx))
			? getPromptCacheTtlMs(model, { cacheRetention: "long" })
			: undefined;

	const rest = () => {
		clearTimeout(timer);
		reading?.abort();
		reading = undefined;
		isKept = false;
	};

	const turn = (on: boolean) => {
		frozen = on;
		setForThisProcess(RETENTION, on ? "long" : yours);
	};

	/** Waits until the cache is to be read again, or moved, or says that there is none to keep. */
	const keep = () => {
		rest();
		const ctx = latest;
		if (!frozen || !ctx) return ctx?.ui.setStatus(FREEZE_STATUS, undefined);
		const model = modelOf(ctx);
		const lasts = model && longest(ctx, model);
		const cached = model && cachedOf(ctx.sessionManager.getBranch(), model);
		isKept = lasts !== undefined && cached !== undefined && cached.until > Date.now();
		// Where nothing could be kept, or nothing was sent yet, there is nothing to miss either.
		ctx.ui.setStatus(FREEZE_STATUS, isKept || !lasts || !cached ? "frozen" : "frozen, cold");
		if (!model || !cached || !lasts || !isKept) return;
		const short = getPromptCacheTtlMs(model, { cacheRetention: "short" }) ?? 0;
		const due = cached.isLong
			? cached.until - lasts + (getCacheWarmingDelayMs(lasts) ?? 0)
			: cached.until + short * GONE_AFTER;
		const last = cached.isLong ? cached.until : cached.until + short;
		timer = setTimeout(() => void send(ctx, model, last), Math.max(0, due - Date.now()));
		timer.unref();
	};

	/** Sends the last request again, for a single token, up to the time after which that is no use. */
	const send = async (ctx: ExtensionContext, model: Model<Api>, last: number): Promise<void> => {
		// A run keeps the cache itself, and as it ends the waiting begins anew.
		if (!ctx.isIdle()) return;
		// The Mac may have slept past it, and to write the whole cache again is not worth it while nobody waits for it.
		if (Date.now() > last) return keep();
		const own = new AbortController();
		reading = own;
		try {
			const options = getCacheWarmingRequestOptions(optionsOf(ctx), own.signal);
			const answer = await ctx.modelRegistry.streamSimple(model, { messages: lastSent.request(ctx) }, options).result();
			if (own.signal.aborted) return;
			if (answer.stopReason === "error") throw new Error(answer.errorMessage);
			const { provider, usage } = answer;
			pi.appendUsage({
				kind: "cache_warm",
				provider,
				model: answer.responseModel ?? answer.model,
				usage,
				note: FROZEN_NOTE,
			});
			keep();
		} catch (error) {
			if (own.signal.aborted) return;
			log("freeze", `the prompt cache could not be kept: ${(error as Error).message}`);
			timer = setTimeout(() => void send(ctx, model, last), AGAIN_MS);
			timer.unref();
		}
	};

	const freeze = (ctx: ExtensionContext) => {
		const model = modelOf(ctx);
		const cached = model && cachedOf(ctx.sessionManager.getBranch(), model);
		const tokens = ctx.getContextUsage()?.tokens ?? 0;
		pi.appendEntry(FROZEN_ENTRY, { frozen: true });
		turn(true);
		const goesOn = "until you say /freeze again or quit";
		if (!model || longest(ctx, model) === undefined) {
			ctx.ui.notify(
				`Frozen ${goesOn}: its context stays whole. Its provider has no cache that Castro could keep.`,
				"info",
			);
		} else if (!cached || cached.until <= Date.now()) {
			ctx.ui.notify(
				`Frozen ${goesOn}: its context stays whole, and its prompt cache warm from your next message on.`,
				"info",
			);
		} else {
			const account = accountNameOf(model.provider) ?? model.provider;
			const counts = hasSubscription(ctx, model.provider) ? ` It counts against the limits of ${account}.` : "";
			ctx.ui.notify(
				`Frozen ${goesOn}: its context stays whole, and its prompt cache warm. ${costText(model, tokens, cached.isLong)}${counts}`,
				"info",
			);
		}
		keep();
	};

	const thaw = (ctx: ExtensionContext) => {
		const kept = keptText(ctx.sessionManager.getBranch());
		pi.appendEntry(FROZEN_ENTRY, { frozen: false });
		turn(false);
		keep();
		ctx.ui.notify(`No longer frozen: it hands off again as others do. ${kept}`.trim(), "info");
	};

	pi.registerCommand("freeze", {
		description: "Keep this session as it is until you unfreeze it: no handoff by itself, and its prompt cache warm",
		handler: async (_args, ctx) => {
			latest = ctx;
			if (frozen) thaw(ctx);
			else freeze(ctx);
		},
	});

	pi.on("session_start", (_event, ctx) => {
		latest = ctx;
		const entries = ctx.sessionManager.getBranch();
		const last = entries.findLast((entry) => entry.type === "custom" && entry.customType === FROZEN_ENTRY);
		const was = last?.type === "custom" && (last.data as { frozen?: boolean }).frozen === true;
		const model = modelOf(ctx);
		const cached = was && model ? cachedOf(entries, model) : undefined;
		// One you come back to within its cache's time, as after /restart, goes on as it was.
		const isStill = cached !== undefined && cached.until > Date.now();
		if (was && !isStill) pi.appendEntry(FROZEN_ENTRY, { frozen: false });
		turn(isStill);
		keep();
	});
	pi.on("cache_warming_decision", () => (isKept ? { action: "stop" } : undefined));
	pi.on("agent_start", rest);
	pi.on("agent_settled", (_event, ctx) => {
		latest = ctx;
		keep();
	});
	pi.on("model_select", (_event, ctx) => {
		latest = ctx;
		if (ctx.isIdle()) keep();
	});
	pi.on("session_shutdown", () => {
		rest();
		turn(false);
		latest?.ui.setStatus(FREEZE_STATUS, undefined);
		latest = undefined;
	});
}
