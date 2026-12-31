import { describe, expect, it } from "vitest";
import { ago, lasted, leftText, resetText, timeText } from "./times.ts";

describe("resetText", () => {
	const now = new Date(2026, 11, 4, 8, 0).getTime();

	it("says how soon within a day, and the day and time beyond", () => {
		expect(resetText(now + 30_000, now)).toBe("now");
		expect(resetText(now + 42 * 60_000, now)).toBe("42m");
		expect(resetText(now + (3 * 60 + 48) * 60_000, now)).toBe("3h 48m");
		expect(resetText(now + 2 * 3_600_000, now)).toBe("2h");
		expect(resetText(new Date(2026, 11, 7, 17, 59).getTime(), now)).toBe("Mon 17:59");
		expect(resetText(new Date(2026, 11, 20, 9, 5).getTime(), now)).toBe("Dec 20 09:05");
	});
});

describe("timeText", () => {
	const now = new Date(2026, 11, 4, 22, 0).getTime();

	it("says the time of day, and the day too once that is not clear", () => {
		expect(timeText(new Date(2026, 11, 5, 3, 10).getTime(), now)).toBe("03:10");
		expect(timeText(new Date(2026, 11, 7, 9, 0).getTime(), now)).toBe("Mon 09:00");
		expect(timeText(new Date(2026, 11, 20, 9, 5).getTime(), now)).toBe("Dec 20 09:05");
	});
});

describe("leftText", () => {
	it("names the two largest units", () => {
		const minute = 60_000;
		expect([27_400, 42 * minute, 228 * minute, 120 * minute, 53 * 60 * minute, 48 * 60 * minute].map(leftText)).toEqual(
			["28s", "42m", "3h 48m", "2h", "2d 5h", "2d"],
		);
	});
});

describe("lasted", () => {
	it("reads as people write it", () => {
		expect([240, 9949, 9951, 59_499, 59_500, 754_000, 3_900_000].map(lasted)).toEqual([
			"0.2s",
			"9.9s",
			"10s",
			"59s",
			"1m 00s",
			"12m 34s",
			"1h 05m",
		]);
	});
});

describe("ago", () => {
	it("is brief", () => {
		expect([5_000, 4 * 60_000, 2 * 3_600_000, 3 * 86_400_000].map((elapsed) => ago(0, elapsed))).toEqual([
			"5s",
			"4m",
			"2h",
			"3d",
		]);
	});
});
