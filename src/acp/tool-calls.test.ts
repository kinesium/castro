import { describe, expect, test } from "vitest";
import { commandOutput, exitCode, fenced, gained, toolTitle } from "./tool-calls.ts";

describe("a command's output in a client's terminal", () => {
	test("goes on where it was, also once only its end is told", () => {
		expect(gained("", "one\n")).toBe("one\n");
		expect(gained("one\n", "one\ntwo\n")).toBe("two\n");
		// The end alone, as pi reports a long output.
		const line = (n: number) => `line ${n} of a long output\n`;
		const lines = (from: number, to: number) =>
			Array.from({ length: to - from }, (_, index) => line(from + index)).join("");
		expect(gained(lines(0, 100), lines(50, 103))).toBe(lines(100, 103));
		// It wrote more than is told between two reports.
		expect(gained(lines(0, 100), lines(200, 210))).toBe(`\n…\n${lines(200, 210)}`);
		expect(gained("one\n", "one")).toBe("");
	});

	test("leaves out what pi adds for the agent, which the exit code says", () => {
		expect(commandOutput("one\n\n\nCommand exited with code 3")).toBe("one\n");
		expect(commandOutput("(no output)")).toBe("");
		expect(exitCode("one\n\n\nCommand exited with code 3", true)).toBe(3);
		expect(exitCode("one\n", false)).toBe(0);
		expect(exitCode("one\n\n\nCommand aborted", true)).toBeNull();
	});
});

test("a fence is longer than any in the text", () => {
	expect(fenced("a\n````ts\nb\n````\n")).toBe("`````\na\n````ts\nb\n````\n`````");
});

test("a call is named by what it does", () => {
	expect(toolTitle("read", { path: "/work/src/app.ts" }, "/work")).toBe("Read src/app.ts");
	expect(toolTitle("bash", { command: "npm test\nnpm run lint" }, "/work")).toBe("npm test\nnpm run lint");
	expect(toolTitle("mcp__sentry__find_issues", { query: "crash" }, "/work")).toBe("Sentry: find issues: crash");
});
