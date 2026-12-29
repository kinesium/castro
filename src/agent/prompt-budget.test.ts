// What Castro's own tools add to every request's cached prefix: their definitions, and their lines among the system
// prompt's rules. They stay lean, so they neither slow the agent nor bloat its context.
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { estimateTokens } from "../tokens.ts";
import { askTool } from "./ask-tool.ts";
import { historyTool } from "./history-tool.ts";

type Defined = Pick<ToolDefinition, "name" | "description" | "parameters" | "promptSnippet" | "promptGuidelines">;

const definitionTokens = (tool: Defined): number =>
	estimateTokens(
		JSON.stringify({ name: tool.name, description: tool.description, input_schema: tool.parameters }) +
			(tool.promptSnippet ?? "") +
			(tool.promptGuidelines ?? []).join("\n"),
	);

it("keeps the tools' definitions lean", () => {
	expect(definitionTokens(historyTool())).toBeLessThan(500);
	expect(definitionTokens(askTool())).toBeLessThan(600);
});
