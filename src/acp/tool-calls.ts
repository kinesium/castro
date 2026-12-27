// How an ACP client shows the agent's tool calls: what each is called there, its kind, the files it works on and what
// it changed or found.
import { isAbsolute, resolve } from "node:path";
import type { ToolCallContent, ToolCallLocation, ToolKind } from "@agentclientprotocol/sdk";
import { describeToolCall, oneLine } from "../agent/session-state.ts";
import type { Question } from "../tui/form.ts";

type Args = Record<string, unknown>;

const KINDS: Record<string, ToolKind> = {
	read: "read",
	ls: "read",
	grep: "search",
	find: "search",
	definition: "search",
	usages: "search",
	diagnostics: "search",
	history: "search",
	edit: "edit",
	write: "edit",
	bash: "execute",
	codemode: "execute",
	background: "execute",
	web_search: "fetch",
	source_check: "fetch",
	fetch_content: "fetch",
	get_search_content: "fetch",
	task: "think",
	idea: "think",
	lesson: "think",
};

/** The tools describeToolCall says more of than their name. */
const DESCRIBED = new Set(["read", "edit", "write", "ls", "grep", "find", "definition", "usages"]);
const MOST_TITLE = 100;

export function toolKind(name: string): ToolKind {
	return KINDS[name] ?? "other";
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");
const capitalized = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

/** What a tool call does, as `Read src/app.ts`, or a command in full. */
export function toolTitle(name: string, args: Args, cwd: string): string {
	if (name === "bash") return text(args.command).trim() || "Run a command";
	if (name === "ask")
		return `Ask: ${questionsOf(args)
			.map((question) => question.asks)
			.join(" ")}`;
	if (DESCRIBED.has(name)) return capitalized(describeToolCall(name, args, cwd));
	// A tool of a server's, as mcp__sentry__find_issues, or of a package's, with the first thing it was given.
	const words = capitalized(
		name
			.replace(/^mcp__/, "")
			.replaceAll("__", ": ")
			.replaceAll("_", " "),
	);
	const first = oneLine(text(Object.values(args).find((value) => typeof value === "string")), MOST_TITLE);
	return first ? `${words}: ${first}` : words;
}

/** The file a tool call works on, with its line where the call names one. */
export function toolLocations(args: Args, cwd: string): ToolCallLocation[] {
	const path = text(args.path);
	if (!path || path.startsWith("~")) return [];
	const line = [args.line, args.offset].find((value) => Number.isInteger(value) && (value as number) > 0);
	return [{ path: isAbsolute(path) ? path : resolve(cwd, path), ...(line ? { line: line as number } : {}) }];
}

/** The ask tool's questions, off its arguments, which may still be on their way. */
function questionsOf(args: Args): Question[] {
	const questions = Array.isArray(args.questions) ? (args.questions as Args[]) : [];
	return questions.map((each) => ({
		name: text(each.name),
		asks: text(each.question),
		options: Array.isArray(each.options) ? (each.options as Question["options"]) : [],
		several: each.several === true,
	}));
}

/** The questions as Markdown, with what each answer means and would look like. */
export function questionsMarkdown(questions: readonly Question[]): string {
	return questions
		.map(({ asks, options }) =>
			[
				`**${asks}**`,
				...options.map(({ label, about, recommended, sample }) => {
					const said = `- ${label}${recommended ? " (recommended)" : ""}${about ? `: ${about}` : ""}`;
					return sample ? `${said}\n\n${sample.replace(/^/gm, "  ")}\n` : said;
				}),
			].join("\n"),
		)
		.join("\n\n");
}

export const textContent = (said: string): ToolCallContent => ({
	type: "content",
	content: { type: "text", text: said },
});

/** A text as it is, in a Markdown fence longer than any in it. */
export function fenced(said: string, language = ""): string {
	const longest = Math.max(2, ...(said.match(/`{3,}/g) ?? []).map((fence) => fence.length));
	const fence = "`".repeat(longest + 1);
	return `${fence}${language}\n${said.replace(/\n$/, "")}\n${fence}`;
}

/** What a call shows before it ran: what it changes in a file, or what it asks. */
export function callContent(name: string, args: Args, cwd: string, before?: string | null): ToolCallContent[] {
	if (name === "ask") return [textContent(questionsMarkdown(questionsOf(args)))];
	const [location] = toolLocations(args, cwd);
	if (!location) return [];
	const { path } = location;
	if (name === "write") return [{ type: "diff", path, oldText: before ?? null, newText: text(args.content) }];
	if (name !== "edit") return [];
	const edits = Array.isArray(args.edits) ? (args.edits as Args[]) : [args];
	return edits.flatMap((edit): ToolCallContent[] =>
		typeof edit.oldText === "string" && typeof edit.newText === "string"
			? [{ type: "diff", path, oldText: edit.oldText, newText: edit.newText }]
			: [],
	);
}

export interface ToolResult {
	content?: { type: string; text?: string; data?: string; mimeType?: string }[];
	details?: unknown;
}

/** The text of a call's result. */
export function resultText(result: ToolResult | undefined): string {
	return (result?.content ?? []).flatMap((part) => (part.type === "text" && part.text ? [part.text] : [])).join("\n");
}

/** What a call that ran shows: what it found, or why it failed; nothing where what it showed before says it all. */
export function resultContent(name: string, result: ToolResult, failed: boolean): ToolCallContent[] | undefined {
	if ((name === "edit" || name === "write") && !failed) return undefined;
	const said = resultText(result);
	const shown: ToolCallContent[] = said ? [textContent(fenced(said, name === "bash" ? "console" : ""))] : [];
	for (const { type, data, mimeType } of result.content ?? []) {
		if (type === "image" && data && mimeType) {
			shown.push({ type: "content", content: { type: "image", data, mimeType } });
		}
	}
	return shown;
}

/** The exit code of a command that ran, or null where it ended without one, as when it was stopped. */
export function exitCode(said: string, failed: boolean): number | null {
	const code = /\bexited with code (\d+)\s*$/.exec(said)?.[1];
	if (code !== undefined) return Number(code);
	return failed ? null : 0;
}

/** What a command that ended wrote, without what pi adds to it for the agent, as the client shows how it ended. */
export function commandOutput(said: string): string {
	return said === "(no output)" ? "" : said.replace(/(?:\n\n)?Command exited with code \d+\s*$/, "");
}

/** How much of what a terminal showed last tells where its output goes on. */
const OVERLAP = 400;

/**
 * What a command's output has gained since it was last shown, as a tool reports the whole of it each time, or its end
 * once it is long.
 */
export function gained(shown: string, now: string): string {
	if (now.startsWith(shown)) return now.slice(shown.length);
	if (shown.startsWith(now)) return "";
	const end = shown.slice(-OVERLAP);
	const at = now.lastIndexOf(end);
	return at === -1 ? `\n…\n${now}` : now.slice(at + end.length);
}
