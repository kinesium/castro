import { describe, expect, it } from "vitest";
import type { ProviderLimits } from "../usage/limit-windows.ts";
import {
	connectionHold,
	goesOnAgain,
	HOLD_ENTRY,
	type Hold,
	heldBefore,
	heldText,
	holdLine,
	limitHold,
	providerHold,
	TAKEN_UP_MESSAGE,
	untilOver,
	wentOnText,
} from "./hold.ts";

const NOW = new Date(2026, 11, 30, 12, 47).getTime();
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const CAUSE = "work-claude hit its 5-hour limit";

const limit = (resetsAt?: number) => ({ kind: "limit" as const, what: "5-hour limit", ...(resetsAt && { resetsAt }) });

function hold(options: { resetsAt?: number; known?: ProviderLimits; failed?: number; spread?: number }): Hold {
	const { resetsAt, known, failed = 0, spread = 0 } = options;
	return limitHold({ cause: CAUSE, limit: limit(resetsAt), known, failed, now: NOW, spread });
}

describe("a hold at a limit", () => {
	it("lasts until a little after the reset, spread so that not all runs go on in the same second", () => {
		const resetsAt = NOW + 2 * HOUR;
		expect(hold({ resetsAt }).until).toBe(resetsAt + 5 * SECOND);
		expect(hold({ resetsAt, spread: 1 }).until).toBe(resetsAt + 15 * SECOND);
	});

	it("takes the reset of the window that is used up where the provider's answer gave none", () => {
		const known: ProviderLimits = {
			provider: "openai-codex",
			windows: [
				{ kind: "session", label: "5h", used: 100, resetsAt: NOW + HOUR },
				{ kind: "weekly", label: "week", used: 100, resetsAt: NOW + 3 * DAY },
				{ kind: "other", label: "9d", used: 40, resetsAt: NOW + 9 * DAY },
			],
			updated: NOW,
			source: "usage endpoint",
		};
		expect(hold({ known }).until).toBe(NOW + 3 * DAY + 5 * SECOND);
	});

	it("tries again after a while where nobody knows the reset, each time later", () => {
		const waits = [0, 1, 2, 3, 4, 9].map((failed) => ((hold({ failed }).until ?? 0) - NOW) / MINUTE);
		expect(waits).toEqual([5, 5, 10, 20, 30, 30]);
	});

	it("does not try again at once where the reset came and did not help", () => {
		expect(hold({ resetsAt: NOW - MINUTE, failed: 1 }).until).toBe(NOW + 5 * MINUTE);
		// A reset further off, as the weekly limit's behind the 5-hour one, is still the one to wait for.
		expect(hold({ resetsAt: NOW + DAY, failed: 3 }).until).toBe(NOW + DAY + 5 * SECOND);
	});
});

describe("a hold for a failing provider", () => {
	it("takes longer each time in a row, up to half an hour", () => {
		const waits = [0, 1, 2, 3, 20].map((failed) => ((providerHold("x", failed, NOW).until ?? 0) - NOW) / SECOND);
		expect(waits).toEqual([30, 60, 120, 300, 1800]);
	});
});

/** A clock that only a hold's own waits move, and that a Mac's sleep moves on by itself. */
function clockwork(sleeps: { at: number; ms: number }[] = []) {
	let now = NOW;
	const waits: number[] = [];
	return {
		waits,
		now: () => now,
		wait: async (ms: number, signal: AbortSignal) => {
			signal.throwIfAborted();
			waits.push(ms);
			now += ms;
			for (const sleep of sleeps.splice(0)) {
				if (now >= sleep.at) now += sleep.ms;
				else sleeps.push(sleep);
			}
		},
	};
}

describe("untilOver", () => {
	const never = async () => {
		throw new Error("asked for the connection");
	};

	it("goes by the clock, so a Mac that slept past the reset does not wait the rest of it", async () => {
		const clock = clockwork([{ at: NOW + MINUTE, ms: 3 * HOUR }]);
		const signal = new AbortController().signal;
		expect(await untilOver(hold({ resetsAt: NOW + 2 * HOUR }), { ...clock, signal, reaches: never })).toBe(true);
		expect(clock.waits.length).toBeLessThanOrEqual(7);
	});

	it("looks for a lost connection until it is back, less often once it has been gone for a while", async () => {
		const clock = clockwork();
		const signal = new AbortController().signal;
		const back = NOW + 11 * MINUTE;
		const lost = connectionHold("https://api.anthropic.com", 0, NOW);
		expect(await untilOver(lost, { ...clock, signal, reaches: async () => clock.now() >= back })).toBe(true);
		expect(new Set(clock.waits)).toEqual(new Set([5 * SECOND, 20 * SECOND]));
	});

	it("has the request try now and then although nothing answers, as it may take another way", async () => {
		const signal = new AbortController().signal;
		const lasts = async (failed: number) => {
			const clock = clockwork();
			const lost = connectionHold("https://bedrock.example", failed, NOW);
			expect(await untilOver(lost, { ...clock, signal, reaches: async () => false })).toBe(true);
			return (clock.now() - NOW) / MINUTE;
		};
		expect([await lasts(0), await lasts(1), await lasts(7)]).toEqual([15, 30, 30]);
	});

	it("is not over once the run is stopped, whether it waits or looks for the connection", async () => {
		const stop = new AbortController();
		const over = untilOver(hold({ resetsAt: Date.now() + HOUR }), { signal: stop.signal, reaches: never });
		stop.abort();
		expect(await over).toBe(false);

		const stopped = new AbortController();
		const lost = connectionHold("https://api.anthropic.com", 0, Date.now());
		const reaches = async () => {
			stopped.abort();
			return true;
		};
		expect(await untilOver(lost, { signal: stopped.signal, reaches })).toBe(false);
	});
});

describe("a hold an agent left behind", () => {
	const held = hold({ resetsAt: NOW + 2 * HOUR });
	const began = { type: "custom", customType: HOLD_ENTRY, data: { hold: held } };
	const failed = { type: "message", message: { role: "assistant", stopReason: "error" } };
	const cutOff = { type: "message", message: { role: "assistant", stopReason: "aborted" } };
	const turnEnd = { type: "custom", customType: "castro-turn", data: {} };

	it("is the session's last, with nothing after it but the answer that was cut off", () => {
		expect(heldBefore([failed, began])).toEqual(held);
		expect(heldBefore([failed, began, cutOff, turnEnd])).toEqual(held);
		const takenUp = { type: "custom_message", customType: TAKEN_UP_MESSAGE };
		expect(heldBefore([failed, began, cutOff, turnEnd, takenUp, cutOff])).toEqual(held);
	});

	it("is none once it ended, or the session went on after it", () => {
		const ended = { ...began, data: { hold: held, ended: "stopped" } };
		expect(heldBefore([failed, began, ended, cutOff])).toBeUndefined();
		expect(heldBefore([began, { type: "message", message: { role: "user" } }, cutOff])).toBeUndefined();
		expect(heldBefore([began, { type: "custom_message", customType: "castro-handoff" }])).toBeUndefined();
		expect(heldBefore([failed])).toBeUndefined();
	});

	it("goes on by itself, unless it was over a day ago", () => {
		expect(goesOnAgain(held, NOW + 20 * HOUR)).toBe(true);
		expect(goesOnAgain(held, NOW + 27 * HOUR)).toBe(false);
		expect(goesOnAgain(connectionHold("https://x", 0, NOW), NOW + 25 * HOUR)).toBe(false);
	});
});

describe("what is said of a hold", () => {
	it("says until when and why", () => {
		const held = hold({ resetsAt: NOW + 2 * HOUR + 13 * MINUTE });
		expect(holdLine(held, NOW)).toBe("On hold until 15:00, as work-claude hit its 5-hour limit");
		expect(heldText(held, NOW)).toBe("as work-claude hit its 5-hour limit, until 15:00");
		const lost = connectionHold("https://api.anthropic.com", 0, NOW);
		expect(holdLine(lost, NOW)).toBe("On hold, as api.anthropic.com could not be reached");
	});

	it("says how it went on", () => {
		const held = hold({ resetsAt: NOW + 2 * HOUR });
		const at = NOW + 2 * HOUR + 13 * MINUTE;
		expect(wentOnText({ hold: held, ended: "went-on", at })).toBe("after 2h 13m");
		expect(wentOnText({ hold: held, ended: "went-on", at: NOW, with: "personal" })).toBe(
			"with personal, as work-claude hit its 5-hour limit",
		);
	});
});
