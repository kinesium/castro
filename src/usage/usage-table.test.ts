import { describe, expect, it } from "vitest";
import type { UsageRow } from "./usage-history.ts";
import { columnCells, columnLabels, firstDayNeeded, money, type SummaryOptions, summarize } from "./usage-table.ts";

/** A Wednesday. */
const NOW = new Date(2026, 11, 30, 15).getTime();
const accountOf = (provider: string) => ({ name: provider, service: provider, isPaid: provider === "key" });
const options: SummaryOptions = { by: "project", weeks: false, now: NOW, accountOf };

const used = (day: string, cost: number, more: Partial<UsageRow> = {}): UsageRow => ({
	day,
	project: "/p/shop-0123abcd",
	provider: "anthropic",
	model: "opus",
	requests: 1,
	input: 1,
	output: 10,
	cacheRead: 0,
	cacheWrite: 0,
	cost,
	...more,
});
const rows = [
	used("2026-10-01", 99),
	used("2026-12-16", 50),
	used("2026-12-17", 1),
	used("2026-12-28", 2, { project: "/p/blog-0123abcd", task: "tides" }),
	used("2026-12-30", 4, { provider: "key" }),
];

describe("the usage history summed up", () => {
	it("has the last fourteen days, today last, and what they went to", () => {
		const { periods, total, groups } = summarize(rows, options);
		expect(periods).toHaveLength(14);
		expect(periods.map(({ cost }) => cost)).toEqual([1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 2, 0, 4]);
		expect(total).toEqual({ cost: 7, paid: 4, requests: 3, output: 30 });
		expect(groups.map(({ name, cost }) => [name, cost])).toEqual([
			["shop", 5],
			["blog", 2],
		]);
	});

	it("has the last twelve weeks, each from its Monday on", () => {
		const { periods } = summarize(rows, { ...options, weeks: true });
		expect(periods).toHaveLength(12);
		expect(periods.at(-1)?.from).toEqual(new Date(2026, 11, 28));
		expect(periods.map(({ cost }) => cost)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 51, 0, 6]);
		expect(firstDayNeeded(NOW)).toBe("2026-10-12");
		// A Sunday is still in the week that began before it.
		const sunday = summarize(rows, { ...options, weeks: true, now: new Date(2026, 11, 27, 1).getTime() });
		expect(sunday.periods.at(-1)?.from).toEqual(new Date(2026, 11, 21));
	});

	it("tells what one day went to, by task, account or model too", () => {
		const names = (more: Partial<SummaryOptions>) =>
			summarize(rows, { ...options, ...more }).groups.map(({ name }) => name);
		expect(summarize(rows, { ...options, only: 11 }).total.cost).toBe(2);
		expect(names({ only: 11 })).toEqual(["blog"]);
		expect(names({ by: "task" })).toEqual(["no task", "tides"]);
		expect(names({ by: "account" })).toEqual(["key", "anthropic"]);
		expect(names({ by: "model" })).toEqual(["opus"]);
	});

	it("draws columns by eighths of a cell, the least of which shows", () => {
		expect(columnCells([0, 0.001, 8, 16], 2)).toEqual([
			[" ", " ", " ", "█"],
			[" ", "▁", "█", "█"],
		]);
		expect(columnCells([0, 0], 1)).toEqual([[" ", " "]]);
	});

	it("names the days, and the months where they begin", () => {
		const { periods } = summarize([], { ...options, now: new Date(2026, 0, 3).getTime() });
		expect(columnLabels(periods, 4)).toEqual({
			days: "21  22  23  24  25  26  27  28  29  30  31  1   2   3",
			months: "Dec                                         Jan",
		});
	});

	it("writes money as it is said", () => {
		expect([0, 0.004, 0.5, 42.1, 999.99, 4878.9, 1234567].map(money)).toEqual([
			"$0.00",
			"<$0.01",
			"$0.50",
			"$42.10",
			"$999.99",
			"$4,879",
			"$1,234,567",
		]);
	});
});
