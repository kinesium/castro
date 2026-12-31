// The agent's scout tool (ADR-0035): it asks up to six questions at once, each of which a scout of its own answers, and
// gets back the answers alone. While they are out, the page has a line for each with what it does; opened afterwards, it
// has their answers.
import {
	type AgentToolResult,
	type ExtensionAPI,
	type ExtensionContext,
	getMarkdownTheme,
	type Theme,
	type ToolDefinition,
} from "@earendil-works/pi-coding-agent";
import { type Component, Container, Markdown, Spacer, Text, truncateToWidth } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { log } from "../log.ts";
import { scoutModel } from "../scouts/model.ts";
import { sendScout, type Used } from "../scouts/send.ts";
import { readSettings } from "../settings.ts";
import { callersEnvironment } from "./environment.ts";
import { wordsOf } from "./look/step-words.ts";
import { startedExtensions } from "./restart.ts";

const MOST_SCOUTS = 6;
/** The tools of pi's and Castro's that only look, which a scout has, and those of a web package that is installed. */
const LOOKS = ["read", "grep", "find", "ls"];
const LOOKS_TOO = [
	...["definition", "usages"],
	...["web_search", "fetch_content", "get_search_content", "source_check"],
];
/** The most of one answer that reaches the agent. */
const MOST_ANSWER = 12_000;

const scoutParameters = Type.Object({
	questions: Type.Array(
		Type.String({
			description:
				"One question, whole in itself, with what narrows it down: names, paths, the words of an error, what you know already",
		}),
		{ minItems: 1, maxItems: MOST_SCOUTS },
	),
});

/** One scout, as the page shows it. */
interface Scouting {
	question: string;
	doing: string;
	steps: number;
	answer?: string;
	failure?: string;
}

export interface ScoutDetails {
	scouts: Scouting[];
	model: string;
}

type Result = AgentToolResult<ScoutDetails | undefined>;

const answerOf = ({ answer, failure }: Scouting): string => {
	if (answer === undefined) return `(No answer: ${failure})`;
	return answer.length > MOST_ANSWER ? `${answer.slice(0, MOST_ANSWER)}\n\n(The rest of it is left out.)` : answer;
};

/** What the agent reads: the answers, under their questions where there are several. */
function answersText(scouts: readonly Scouting[]): string {
	const [first] = scouts;
	if (scouts.length === 1 && first) return answerOf(first);
	return scouts.map((scout) => `## ${scout.question}\n\n${answerOf(scout)}`).join("\n\n");
}

/** What a scout does, in the words the page has for the same step of the agent's own. */
function stepWords(tool: string, args: Record<string, unknown>, cwd: string): string {
	const { doing, target } = wordsOf({ toolName: tool, args, cwd, isPartial: true } as Parameters<typeof wordsOf>[0]);
	return [doing, target].filter(Boolean).join(" ");
}

/** One line for each that is out, with what it does now. */
class Out implements Component {
	readonly #scouts: readonly Scouting[];
	readonly #theme: Theme;

	constructor(scouts: readonly Scouting[], theme: Theme) {
		this.#scouts = scouts;
		this.#theme = theme;
	}

	invalidate(): void {}

	render(width: number): string[] {
		return this.#scouts.map(({ question, doing, answer, failure }) => {
			const [sign, color] = failure
				? ["✗", "error" as const]
				: answer
					? ["✓", "success" as const]
					: ["·", "dim" as const];
			const asks = truncateToWidth(question.replace(/\s+/g, " "), Math.max(16, Math.floor(width * 0.55)), "…");
			const now = answer ? "" : (failure ?? doing);
			return truncateToWidth(
				`${this.#theme.fg(color, sign)} ${this.#theme.fg("muted", asks)}  ${this.#theme.fg(failure ? "error" : "dim", now)}`,
				width,
				"…",
			);
		});
	}
}

/** The answers whole, each under its question. */
function answers(scouts: readonly Scouting[], theme: Theme): Component {
	const all = new Container();
	scouts.forEach((scout, at) => {
		if (at > 0) all.addChild(new Spacer(1));
		if (scouts.length > 1) all.addChild(new Text(theme.bold(scout.question), 0, 0));
		all.addChild(new Markdown(answerOf(scout), 0, 0, getMarkdownTheme()));
	});
	return all;
}

function render(
	result: Result,
	{ expanded, isPartial }: { expanded: boolean; isPartial: boolean },
	theme: Theme,
): Component {
	const scouts = result.details?.scouts ?? [];
	if (isPartial) return new Out(scouts, theme);
	if (expanded) return answers(scouts, theme);
	const failed = scouts.filter(({ failure }) => failure);
	return failed.length > 0 ? new Out(failed, theme) : new Container();
}

export function scoutTool(pi: ExtensionAPI): ToolDefinition<typeof scoutParameters, ScoutDetails | undefined> {
	return {
		name: "scout",
		label: "Scout",
		description:
			"Sends scouts to find things out: helpers on a small model that can only read and search. Each takes one question, looks around by itself and comes back with a short answer that names the places. They go side by side, and what they read stays out of your context. A scout knows nothing of this conversation.",
		promptSnippet: "Send helpers that read and search for you and come back with short answers",
		promptGuidelines: [
			"Send scouts, several questions in one call, when an answer takes reading more than a few files or web pages: where something is handled, how a part works, what a library's docs say. Read yourself what you are about to change, and check in the code what much depends on.",
		],
		parameters: scoutParameters,
		renderResult: render,
		async execute(_toolCallId, { questions }, signal, onUpdate, ctx): Promise<Result> {
			if (!ctx.model) throw new Error("The session has no model, so scouts have none either");
			const { model: wanted } = readSettings().settings.scouts;
			const model = scoutModel(ctx.modelRegistry.getAvailable(), ctx.model, wanted);
			const scouts = questions.map((question): Scouting => ({ question, doing: "Setting out", steps: 0 }));
			const details: ScoutDetails = { scouts, model: model.id };
			const told = () => onUpdate?.({ content: [{ type: "text", text: "" }], details: structuredClone(details) });
			told();
			log("agent", `sent ${scouts.length} scouts on ${model.provider}/${model.id}`);
			await Promise.all(scouts.map((scout) => sent(pi, ctx, scout, `${model.provider}/${model.id}`, signal, told)));
			signal?.throwIfAborted();
			const [first] = scouts;
			if (first && scouts.every(({ failure }) => failure))
				throw new Error(`No scout came back with an answer: ${first.failure}`);
			return { content: [{ type: "text", text: answersText(scouts) }], details };
		},
	};
}

/** Sends one scout and keeps what comes of it. */
async function sent(
	pi: ExtensionAPI,
	{ cwd }: ExtensionContext,
	scout: Scouting,
	model: string,
	signal: AbortSignal | undefined,
	told: () => void,
): Promise<void> {
	const active = new Set(pi.getActiveTools());
	const extensions = startedExtensions().flatMap((path) => ["--extension", path]);
	try {
		scout.answer = await sendScout({
			question: scout.question,
			cwd,
			model,
			tools: [...LOOKS, ...LOOKS_TOO.filter((tool) => active.has(tool))],
			program: { file: process.execPath, args: [...process.execArgv, process.argv[1] ?? "", ...extensions] },
			env: callersEnvironment(process.env),
			signal,
			onStep: (tool, args) => {
				scout.steps++;
				scout.doing = stepWords(tool, args, cwd);
				told();
			},
			// The session's cost has theirs, which its own messages do not carry.
			onUsed: ({ provider, model: id, usage }: Used) =>
				pi.appendUsage({ kind: "subagent", provider, model: id, usage, note: "scout" }),
		});
	} catch (error) {
		scout.failure = (error as Error).message;
		if (!signal?.aborted) log("agent", `a scout came back without an answer: ${scout.failure}`);
	}
	told();
}
