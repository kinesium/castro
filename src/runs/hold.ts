// Holds (CONTEXT.md, "Hold"; ADR-0033; the spec's "Runs that hold"): a run that stops for something that passes, an
// account's limit, a lost connection or a failing provider, holds until that is over rather than end, and then goes on
// from where it stopped. Here is how long each holds, how it waits, what is said of it, and how a session's entries tell
// one its agent left behind.
import { setTimeout as sleep } from "node:timers/promises";
import { lasted, timeText } from "../tui/times.ts";
import type { LimitHit } from "../usage/limit-hits.ts";
import { type ProviderLimits, windowAt } from "../usage/limit-windows.ts";

export type HoldReason = "limit" | "connection" | "provider";

export interface Hold {
	reason: HoldReason;
	/** What stopped the run, as a sentence of its own: work-claude hit its 5-hour limit. */
	cause: string;
	began: number;
	/** When the run goes on, or tries to; nobody knows it of a lost connection. */
	until?: number;
	/** Where the provider is looked for instead, and when the run goes on although it was not found there. */
	lost?: { address: string; triesAt: number };
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long after a limit's reset a run goes on, as this Mac's clock may be a little ahead of the provider's. */
const AFTER_RESET_MS = 5 * SECOND;
/** Over how long the runs that hold for the same reset spread, so they do not all go on in the same second. */
const SPREAD_MS = 10 * SECOND;
/** How long each hold in a row for a failing provider takes, the last one for every further one. */
const PROVIDER_TRIES = [30 * SECOND, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 20 * MINUTE, 30 * MINUTE];
/** The same for a limit whose reset nobody knows, or whose reset came and did not help. */
const LIMIT_TRIES = [5 * MINUTE, 10 * MINUTE, 20 * MINUTE, 30 * MINUTE];
/** The same for a connection that seems lost, as the request itself may get through where looking for it does not. */
const CONNECTION_TRIES = [15 * MINUTE, 30 * MINUTE];
/** The most a hold sleeps before it looks at the clock again, since a timer stands still while the Mac sleeps. */
const LOOK_AT_CLOCK_MS = 10 * SECOND;
/** How often a lost connection is looked for, at first and once it has been gone for a while. */
const LOOK_FOR_CONNECTION_MS = 5 * SECOND;
const LOOK_LATER_MS = 20 * SECOND;
const GONE_FOR_A_WHILE_MS = 10 * MINUTE;
/** How long after its end a hold that an agent left behind still goes on by itself as the session starts again. */
const LEFT_BEHIND_MS = DAY;

/** The try after so many in a row, or the last one. */
const tryAfter = (tries: readonly number[], failed: number): number =>
	tries[Math.min(failed, tries.length - 1)] as number;

/** When the limit an account hit resets, where the provider's answer did not say: with its window that is used up. */
function resetOfSpent(limits: ProviderLimits | undefined, now: number): number | undefined {
	const spent = (limits?.windows ?? []).map((window) => windowAt(window, now)).filter((window) => window.used >= 100);
	const resets = spent.flatMap(({ resetsAt }) => (resetsAt === undefined ? [] : [resetsAt]));
	return resets.length > 0 ? Math.max(...resets) : undefined;
}

export interface LimitStop {
	/** What the account hit: work-claude hit its 5-hour limit. */
	cause: string;
	limit: LimitHit;
	/** What is known of the account's limit windows. */
	known: ProviderLimits | undefined;
	/** How many holds the run had in a row since its last answer. */
	failed: number;
	now: number;
	/** Where in the spread this run goes on, from 0 to 1. */
	spread?: number;
}

/** The hold of a run at its account's limit: until the reset, or where that is unknown or did not help, a while. */
export function limitHold({ cause, limit, known, failed, now, spread = Math.random() }: LimitStop): Hold {
	const resetsAt = limit.resetsAt ?? resetOfSpent(known, now);
	const again = now + tryAfter(LIMIT_TRIES, Math.max(0, failed - 1));
	const reset = resetsAt === undefined ? undefined : resetsAt + AFTER_RESET_MS + Math.round(spread * SPREAD_MS);
	const until = reset === undefined || (failed > 0 && reset < again) ? again : reset;
	return { reason: "limit", cause, began: now, until };
}

/** The hold of a run whose requests reach nobody, until something answers at their address. */
export const connectionHold = (address: string, failed: number, now: number): Hold => ({
	reason: "connection",
	cause: `${new URL(address).host} could not be reached`,
	began: now,
	lost: { address, triesAt: now + tryAfter(CONNECTION_TRIES, failed) },
});

/** The hold of a run whose provider fails, longer each time in a row. */
export const providerHold = (cause: string, failed: number, now: number): Hold => ({
	reason: "provider",
	cause,
	began: now,
	until: now + tryAfter(PROVIDER_TRIES, failed),
});

export interface HoldWait {
	/** Aborts once the run is stopped, or is to go on at once. */
	signal: AbortSignal;
	/** Whether something answers at an address, which a hold for a lost connection asks. */
	reaches: (address: string) => Promise<boolean>;
	now?: () => number;
	wait?: (ms: number, signal: AbortSignal) => Promise<unknown>;
}

/** Waits until what a run holds for is over, or the signal aborts; says whether it is over. */
export async function untilOver(hold: Hold, options: HoldWait): Promise<boolean> {
	const { signal, reaches, now = Date.now, wait = (ms, signal) => sleep(ms, undefined, { signal }) } = options;
	const rest = (ms: number) =>
		wait(ms, signal).catch((error: Error) => {
			if (!signal.aborted) throw error;
		});
	const { began, lost, until = lost?.triesAt ?? began } = hold;
	while (!signal.aborted) {
		const left = until - now();
		if (left <= 0) return true;
		if (lost && (await reaches(lost.address))) return !signal.aborted;
		const isLongGone = now() - began >= GONE_FOR_A_WHILE_MS;
		const most = !lost ? LOOK_AT_CLOCK_MS : isLongGone ? LOOK_LATER_MS : LOOK_FOR_CONNECTION_MS;
		await rest(Math.min(left, most));
	}
	return false;
}

/** What a run does that holds, in a few words: On hold until 15:00. */
export const holdText = ({ until }: Hold, now: number): string =>
	until === undefined ? "On hold" : `On hold until ${timeText(until, now)}`;

/** The same with why: On hold until 15:00, as work-claude hit its 5-hour limit. */
export const holdLine = (hold: Hold, now: number): string => `${holdText(hold, now)}, as ${hold.cause}`;

/** The custom entry a session keeps of a hold as it begins, and another as it ends. */
export const HOLD_ENTRY = "castro-hold";
/** The custom message that starts the run that takes up a hold again. */
export const TAKEN_UP_MESSAGE = "castro-hold-taken-up";

/** A hold, and how it ended once it did: the run went on, or you stopped it. */
export interface HoldRecord {
	hold: Hold;
	ended?: "went-on" | "stopped";
	/** When it ended. */
	at?: number;
	/** What you had it go on with: another account, or another model of the same. */
	with?: string;
}

/** Why a run began to hold, and until when: as work-claude hit its 5-hour limit, until 15:00. */
export const heldText = ({ cause, until }: Hold, now: number): string =>
	`as ${cause}${until === undefined ? "" : `, until ${timeText(until, now)}`}`;

/** How a run went on after a hold: after 2h 13m, or with work-claude after 3m, as personal hit its 5-hour limit. */
export function wentOnText({ hold, at = hold.began, with: other }: HoldRecord): string {
	const { began, cause } = hold;
	const after = at - began < SECOND ? "" : `after ${lasted(at - began)}`;
	return other ? `${["with", other, after].filter(Boolean).join(" ")}, as ${cause}` : after || "at once";
}

interface EntryLike {
	type: string;
	customType?: string;
	data?: unknown;
	message?: { role: string; stopReason?: string };
}

/**
 * The hold a session's agent left behind, as it was restarted or its terminal went away, by the session's entries: one
 * that has no end, and that nothing followed but the answer the agent's end cut off, maybe that of an agent that had
 * taken it up again.
 */
export function heldBefore(branch: readonly EntryLike[]): Hold | undefined {
	for (let index = branch.length - 1; index >= 0; index--) {
		const { type, customType, data, message } = branch[index] as EntryLike;
		if (type === "custom" && customType === HOLD_ENTRY) {
			const record = data as HoldRecord | undefined;
			return record?.ended ? undefined : record?.hold;
		}
		const isCutOff = message?.role === "assistant" && message.stopReason === "aborted";
		const isTakenUp = type === "custom_message" && customType === TAKEN_UP_MESSAGE;
		if ((type === "custom_message" && !isTakenUp) || (message && !isCutOff)) return undefined;
	}
	return undefined;
}

/** Whether a hold an agent left behind goes on by itself, or was over so long ago that you only came to look. */
export const goesOnAgain = ({ began, until }: Hold, now: number): boolean => now - (until ?? began) < LEFT_BEHIND_MS;
