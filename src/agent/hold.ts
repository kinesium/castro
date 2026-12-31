// Runs that hold, in the agent (ADR-0033; the spec's "Runs that hold"): a run whose request fails for something that
// passes goes on by itself once that is over, in the same turn, so nothing that waits for the turn's end, as kalfa's
// workers or Casterm do, takes it for finished. pi settles a run only once its extensions agree: there the failed answer
// is taken out of the context and the run continued, whose next turn waits before it sends its request, on the run's
// own signal, so Esc, /new and quitting stop it as they stop any run. That request is the one that failed, on the model
// the session has by then. A context worth renewing is handed off first, as reading it anew costs most.
// A hold that a restart or the loss of the terminal cut off goes on as the session starts again.
import { getPromptCacheTtlMs } from "@earendil-works/pi-ai";
import { isContextOverflow, isRetryableAssistantError } from "@earendil-works/pi-ai/compat";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { log } from "../log.ts";
import {
	connectionHold,
	goesOnAgain,
	HOLD_ENTRY,
	type Hold,
	type HoldReason,
	type HoldRecord,
	heldBefore,
	heldText,
	holdLine,
	limitHold,
	providerHold,
	TAKEN_UP_MESSAGE,
	untilOver,
	wentOnText,
} from "../runs/hold.ts";
import { reaches } from "../runs/reaches.ts";
import { DEFAULT_SETTINGS, type RunSettings, readSettings } from "../settings.ts";
import { readProviderLimits } from "../usage/limit-windows.ts";
import { type Failure, lastFailure } from "./accounts/failures.ts";
import { accountNameOf } from "./accounts/known-accounts.ts";
import { type Switch, takePendingSwitch } from "./accounts/pending-switch.ts";
import { setModelOnceKnown } from "./accounts/set-model.ts";
import { handOffInRun, handoffUnderWay, handsOffInRun, switchHandsOff } from "./handoff.ts";
import { Noted } from "./look/noted.ts";
import type { Model } from "./routed-model.ts";
import { oneLine } from "./session-state.ts";
import { stopsForAWhile, watchStopSignals } from "./stopping.ts";

/** How long after a session started a hold is taken up again, once its first page is drawn. */
const TAKE_UP_MS = 300;
/** The most of a provider's own words a hold repeats. */
const MOST_OF_ERROR = 100;

/** A hold that is under way. */
interface Held {
	hold: Hold;
	/** Has the run go on at once. */
	release: AbortController;
	/** The model you had it go on with. */
	switched?: Switch;
}

const shared: {
	settings: RunSettings;
	/** What the run's next turn waits for before its request, and the model it goes on with at once where you chose one. */
	next?: { hold: Hold; switched?: Switch };
	held?: Held;
	/** How many holds in a row were over without an answer since, by what for. */
	inARow: Map<HoldReason, number>;
	/** What takes up a hold again that the session's last agent left behind. */
	takesUp?: NodeJS.Timeout;
	listeners: Set<() => void>;
} = { settings: DEFAULT_SETTINGS.runs, inARow: new Map(), listeners: new Set() };

/** What the run holds for now, if it does. */
export function currentHold(): Hold | undefined {
	return shared.held?.hold;
}

/** Calls back as a run begins to hold, and as it goes on or is stopped; returns how to stop. */
export function onHoldChange(listener: () => void): () => void {
	shared.listeners.add(listener);
	return () => shared.listeners.delete(listener);
}

/** Has a run that holds go on at once; says whether one did. */
export function goOnNow(): boolean {
	const { held } = shared;
	held?.release.abort();
	return held !== undefined;
}

/** Has a run that holds go on at once with a model you chose; says whether there was one that could. */
export async function goOnWith(pi: ExtensionAPI, ctx: ExtensionContext, chosen: Switch): Promise<boolean> {
	const { held } = shared;
	if (!held) return false;
	const isMoved = await setModelOnceKnown(pi, ctx.modelRegistry, chosen.model);
	if (!isMoved) {
		ctx.ui.notify(`${chosen.account} could not take ${chosen.model.id}: it has no login here`, "warning");
		return true;
	}
	held.switched = chosen;
	held.release.abort();
	return true;
}

function change(held: Held | undefined): void {
	shared.held = held;
	for (const listener of shared.listeners) listener();
}

/** Where a model's requests go, by which its connection is looked for. */
function addressOf(model: Model | undefined): string | undefined {
	try {
		return model && new URL(model.baseUrl).origin;
	} catch {
		return undefined;
	}
}

/** What a provider said as it failed: the message in the JSON it often sends, or else its first words. */
function saidBy(errorMessage: string | undefined): string {
	const [, inside] = /"message"\s*:\s*"((?:[^"\\]|\\.)+)"/.exec(errorMessage ?? "") ?? [];
	return oneLine(inside ?? errorMessage ?? "it did not say why", MOST_OF_ERROR);
}

/** What a run does whose request failed, where that passes: holds, or goes on with the model you chose meanwhile. */
async function nextOf(failure: Failure, ctx: ExtensionContext): Promise<typeof shared.next> {
	const { hit, message, account, provider, isRefused } = failure;
	const inARow = (reason: HoldReason) => shared.inARow.get(reason) ?? 0;
	if (hit) {
		const now = Date.now();
		const { limit, cause } = hit;
		const known = readProviderLimits(provider);
		const hold = limitHold({ cause, limit, known, failed: inARow("limit"), now });
		const switched = takePendingSwitch();
		if (switched) return { hold, switched };
		// Credit comes back with a payment rather than with time, so the limit prompt asks what to do.
		return limit.kind === "limit" && shared.settings.holdAtLimit ? { hold } : undefined;
	}
	const model = ctx.modelRegistry.find(provider, message.model);
	if (!shared.settings.holdAtFailure || isContextOverflow(message, model?.contextWindow)) return undefined;
	const address = isRefused ? undefined : addressOf(model);
	if (address && !(await reaches(address))) return { hold: connectionHold(address, inARow("connection"), Date.now()) };
	if (!isRetryableAssistantError(message)) return undefined;
	const hold = providerHold(`${account} failed: ${saidBy(message.errorMessage)}`, inARow("provider"), Date.now());
	const switched = takePendingSwitch();
	return switched ? { hold, switched } : { hold };
}

/** Whether the prompt cache a run's requests read expired while the run held for so long. */
function lostItsCache(model: Model | undefined, held: number): boolean {
	const ttl = model && getPromptCacheTtlMs(model, undefined);
	return ttl !== undefined && held >= ttl;
}

/** Waits until the run's next request may go out; says what the run goes on with, or nothing where it was stopped. */
async function holdRun(pi: ExtensionAPI, ctx: ExtensionContext, hold: Hold): Promise<Held | undefined> {
	const held: Held = { hold, release: new AbortController() };
	const { signal } = ctx;
	log("runs", holdLine(hold, Date.now()));
	change(held);
	await untilOver(hold, { signal: AbortSignal.any([held.release.signal, ...(signal ? [signal] : [])]), reaches });
	change(undefined);
	if (!signal?.aborted) return held;
	// One that a restart cuts off, or the loss of the terminal, is taken up again as the session starts again.
	if (!(await stopsForAWhile())) keep(pi, { ended: "stopped", hold, at: Date.now() });
	return undefined;
}

/** Keeps in the session how a hold ended. */
function keep(pi: ExtensionAPI, record: HoldRecord): void {
	const { cause, began } = record.hold;
	if (record.ended) log("runs", `${record.ended} after ${Math.round((Date.now() - began) / 1000)} s, as ${cause}`);
	pi.appendEntry<HoldRecord>(HOLD_ENTRY, record);
}

/** Holds a run until it goes on, and has it hand off first where its context is worth renewing. */
async function goOn(pi: ExtensionAPI, ctx: ExtensionContext, next: NonNullable<typeof shared.next>): Promise<void> {
	const { hold } = next;
	const from = ctx.model;
	let { switched } = next;
	if (switched && !(await setModelOnceKnown(pi, ctx.modelRegistry, switched.model))) {
		ctx.ui.notify(`${switched.account} could not take ${switched.model.id}: it has no login here`, "warning");
		switched = undefined;
	}
	if (!switched) {
		const held = await holdRun(pi, ctx, hold);
		if (!held) return;
		switched = held.switched;
		// Going on before its time says nothing of whether that will help.
		if (held.release.signal.aborted) shared.inARow.delete(hold.reason);
	}
	const isMoved = switched !== undefined && switched.model.provider !== from?.provider;
	const other = isMoved ? switched?.account : switched?.model.id;
	keep(pi, { ended: "went-on", hold, at: Date.now(), ...(other ? { with: other } : {}) });
	if (!switchHandsOff(ctx)) return;
	if (switched && isMoved) await handOffInRun("limit", { text: hold.cause, account: switched.account });
	else if (hold.reason === "limit" || lostItsCache(from, Date.now() - hold.began)) {
		const same = accountNameOf(ctx.model?.provider ?? "") ?? ctx.model?.provider ?? "the same account";
		await handOffInRun("held", { text: hold.cause, account: same });
	}
}

/** Takes up a hold that an agent left behind, in a run of its own, unless you came to look long after it was over. */
function takeUpAgain(pi: ExtensionAPI, ctx: ExtensionContext, hold: Hold): void {
	if (!ctx.isIdle()) return;
	const { cause } = hold;
	if (!goesOnAgain(hold, Date.now())) {
		keep(pi, { ended: "stopped", hold, at: Date.now() });
		ctx.ui.notify(`This session stopped as ${cause}; send a message to carry its work on.`, "info");
		return;
	}
	shared.next = { hold };
	const content = `The agent started again while this session held in the middle of its work, as ${cause}. Carry the work on from where it stopped.`;
	pi.sendMessage({ customType: TAKEN_UP_MESSAGE, content, display: true }, { triggerTurn: true });
}

/** Has the agent's runs hold for what passes, while it runs in pi's interactive mode. */
export function runsThatHold(pi: ExtensionAPI): void {
	pi.registerEntryRenderer<HoldRecord>(HOLD_ENTRY, ({ data }) => {
		// The turn's end says that one was stopped.
		if (!data || data.ended === "stopped") return undefined;
		return data.ended
			? new Noted({ sign: "●", ink: "accent", name: "Went on", says: wentOnText(data) })
			: new Noted({ sign: "○", name: "On hold", says: heldText(data.hold, data.hold.began) });
	});
	pi.registerMessageRenderer(TAKEN_UP_MESSAGE, () => new Noted({ name: "Takes up its work again" }));

	pi.on("session_start", (_event, ctx) => {
		shared.next = undefined;
		shared.inARow.clear();
		shared.settings = readSettings().settings.runs;
		if (ctx.mode !== "tui") return;
		watchStopSignals();
		const left = heldBefore(ctx.sessionManager.getBranch());
		if (left) shared.takesUp = setTimeout(() => takeUpAgain(pi, ctx, left), TAKE_UP_MS).unref();
	});
	pi.on("session_shutdown", () => clearTimeout(shared.takesUp));

	pi.on("message_end", ({ message }) => {
		if (message.role === "assistant" && message.stopReason !== "error" && message.stopReason !== "aborted")
			shared.inARow.clear();
	});

	pi.on("agent_before_settle", async (event, ctx) => {
		if (event.outcome !== "error" || ctx.mode !== "tui") return undefined;
		// A handoff that is no part of a run has no work to go on with.
		if (handoffUnderWay() && !handsOffInRun()) return undefined;
		const failure = lastFailure(ctx);
		const next = failure && (await nextOf(failure, ctx));
		if (!next) return undefined;
		const { hold, switched } = next;
		shared.next = next;
		shared.inARow.set(hold.reason, (shared.inARow.get(hold.reason) ?? 0) + 1);
		return {
			entries: [
				...event.entries,
				{ type: "context_edit", targetId: failure.entryId, replacement: null },
				...(switched ? [] : [{ type: "custom" as const, customType: HOLD_ENTRY, data: { hold } }]),
			],
			continue: true,
		};
	});

	pi.on("turn_start", async (_event, ctx) => {
		const { next } = shared;
		shared.next = undefined;
		if (next) await goOn(pi, ctx, next);
	});

	// One you stopped while pi was about to settle it has no next turn, which would have held.
	pi.on("agent_settled", () => {
		const { next } = shared;
		shared.next = undefined;
		if (next && !next.switched) keep(pi, { ended: "stopped", hold: next.hold, at: Date.now() });
	});
}
