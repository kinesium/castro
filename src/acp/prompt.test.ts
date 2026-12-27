import { expect, test } from "vitest";
import { piPrompt } from "./prompt.ts";

test("a prompt names the files and selections you mentioned, with what they hold after it", () => {
	const { message, images } = piPrompt(
		[
			{ type: "text", text: "Compare " },
			{ type: "resource_link", name: "app.ts", uri: "file:///work/src/my%20app.ts" },
			{ type: "text", text: " with " },
			{ type: "resource", resource: { uri: "file:///work/src/b.ts#L3:5", text: "const b = 1;\n" } },
			{ type: "text", text: " and " },
			{ type: "resource_link", name: "the docs", uri: "https://example.com/docs" },
			{ type: "image", data: "aGk=", mimeType: "image/png" },
		],
		"/work",
	);
	expect(message).toBe(
		"Compare src/my app.ts with src/b.ts:3-5 and [the docs](https://example.com/docs)\n\nsrc/b.ts:3-5:\n```\nconst b = 1;\n```",
	);
	expect(images).toEqual([{ type: "image", data: "aGk=", mimeType: "image/png" }]);
	expect(piPrompt([{ type: "resource_link", name: "etc", uri: "file:///etc/hosts" }], "/work").message).toBe(
		"/etc/hosts",
	);
});
