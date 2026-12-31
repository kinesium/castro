import { describe, expect, it } from "vitest";
import { messageParts } from "./added-lines.ts";

describe("a message with the lines Castro added", () => {
	it("is told apart from them, whichever it has", () => {
		const [reverted, location] = ["src/a.ts, 1 hunk (reviewing this session)", "Editor: src/a.ts:1:1"];
		expect(messageParts(`Fix\n\nthis\n\nReverted in review: ${reverted}\n\n${location}`)).toEqual({
			own: "Fix\n\nthis",
			reverted,
			location,
		});
		expect(messageParts(`Fix this\n\nReverted in review: ${reverted}`)).toEqual({ own: "Fix this", reverted });
		expect(messageParts(`Fix this\n\n${location}`)).toEqual({ own: "Fix this", location });
		expect(messageParts("Fix this")).toEqual({ own: "Fix this" });
	});

	it("keeps what you wrote yourself, even where it reads like one", () => {
		const own = "What does this mean?\n\nReverted in review: src/a.ts\nand then?";
		expect(messageParts(own)).toEqual({ own });
		expect(messageParts("Reverted in review: src/a.ts")).toEqual({ own: "Reverted in review: src/a.ts" });
	});
});
