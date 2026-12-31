import type { Api, Model, Usage } from "@earendil-works/pi-ai";
import type { SessionEntry } from "@earendil-works/pi-coding-agent";
import { describe, expect, it } from "vitest";
import { cachedOf, costText, keptText } from "./freeze.ts";

const MINUTE = 60_000;
const START = Date.parse("2026-12-31T05:00:00.000Z");
const at = (minute: number) => new Date(START + minute * MINUTE).toISOString();
const model = {
	id: "claude-opus-5-6",
	provider: "anthropic",
	cost: { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
	promptCache: { short: 300, long: 3600 },
} as Model<Api>;

const usageOf = (more: Partial<Usage>, total = 0) =>
	({ input: 2, output: 5, cacheRead: 0, cacheWrite: 0, ...more, cost: { total } }) as Usage;
const answer = (minute: number, more: Partial<Usage>) =>
	({
		type: "message",
		timestamp: at(minute + 1),
		message: {
			role: "assistant",
			provider: "anthropic",
			model: "claude-opus-5-6",
			timestamp: START + minute * MINUTE,
			usage: usageOf(more),
		},
	}) as unknown as SessionEntry;
const warmed = (minute: number, note?: string, total = 0) =>
	({
		type: "usage",
		kind: "cache_warm",
		provider: "anthropic",
		timestamp: at(minute),
		note,
		usage: usageOf({ cacheRead: 9 }, total),
	}) as SessionEntry;
const until = (minute: number) => START + minute * MINUTE;

describe("what the provider still has of a session", () => {
	it("lasts from the last request that used its cache, as long as the one that was written last does", () => {
		const short = answer(0, { cacheRead: 100, cacheWrite: 20 });
		const long = answer(2, { cacheWrite: 20, cacheWrite1h: 20 });
		expect(cachedOf([short], model)).toEqual({ until: until(5), isLong: false });
		// To ask for the long one with the very same request reads the short one, and moves nothing.
		expect(cachedOf([short, warmed(4, "frozen")], model)).toEqual({ until: until(9), isLong: false });
		expect(cachedOf([short, long, warmed(50, "frozen")], model)).toEqual({ until: until(110), isLong: true });
	});

	it("is nothing for another model or another account than the one that answered last", () => {
		const entries = [answer(0, { cacheWrite: 100 }), warmed(1)];
		expect(cachedOf(entries, { ...model, id: "claude-haiku-5" })).toBeUndefined();
		expect(cachedOf(entries, { ...model, provider: "anthropic-2" })).toBeUndefined();
	});

	it("is not what a request that failed says, and nothing where none was sent or the model has no cache", () => {
		expect(cachedOf([answer(0, { cacheWrite: 100 }), answer(3, { input: 0 })], model)?.until).toBe(until(5));
		expect(cachedOf([], model)).toBeUndefined();
		expect(cachedOf([answer(0, { cacheWrite: 1 })], { ...model, promptCache: undefined })).toBeUndefined();
	});
});

describe("what a frozen session costs", () => {
	it("is said before, against coming back to a cold cache", () => {
		expect(costText(model, 150_000, false)).toBe(
			"Moving its 150k tokens to the 1-hour cache takes $1.20 once, and keeping them $0.03 an hour, at API prices; coming back to a cold one would take $0.75 each time.",
		);
		expect(costText(model, 150_000, true)).toMatch(/^Keeping its 150k tokens takes \$0\.03 an hour, at API prices;/);
		// A provider that asks nothing for writing, whose cache lasts a day.
		const other = {
			...model,
			cost: { input: 1, output: 8, cacheRead: 0.1, cacheWrite: 0 },
			promptCache: { long: 86_400 },
		};
		expect(costText(other as Model<Api>, 100_000, false)).toMatch(
			/to the 24-hour cache takes \$0\.10 once, .* less than \$0\.01/,
		);
	});

	it("and what it took is said after, since it was frozen last", () => {
		const frozen = { type: "custom", customType: "castro-frozen", data: { frozen: true } } as unknown as SessionEntry;
		expect(
			keptText([warmed(0, "frozen", 5), frozen, warmed(1, "frozen", 1.2), warmed(2), warmed(3, "frozen", 0.03)]),
		).toBe("Keeping it warm took $1.23 at API prices.");
		expect(keptText([frozen])).toBe("");
	});
});
