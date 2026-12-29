// What Castro and kalfa say to each other as a session goes on: kalfa's contract, protocol 1 (docs/contract.md in
// github.com/kinesium/kalfa). Castro asks what to load for a session, hands in what happens in it, and gets back what
// the agent should read, what is refused and what to tell you.
import { KalfaError, startKalfa } from "./program.ts";

const PROTOCOL = 1;

/** What Castro does itself, so kalfa's Modules for it stay out. */
export const CASTROS_DUTIES: readonly string[] = ["context-renewal", "usage", "work-view"];

const SAID = {
	protocol: PROTOCOL,
	harness: "castro",
	can: ["context-injection", "command-block", "turn-stop", "turn-end", "compaction", "transcript", "skills"],
	does: CASTROS_DUTIES,
};

/** The session Castro asks for. */
export interface AskingSession {
	cwd: string;
	id: string;
	file?: string;
}

export interface EventCondition {
	/** A regular expression with the flag u, over the event's document. */
	matches?: string;
}

export interface Resources {
	modules: { name: string; title: string }[];
	events: Record<string, EventCondition | undefined>;
	skills: { name: string; description: string; dir: string }[];
	commands: { allow: string[]; ask: string[]; deny: string[] };
	env: Record<string, string>;
	/** The files that change this answer. */
	watch: string[];
	notice: string[];
}

export interface Answer {
	context: string[];
	block: string[];
	quiet: boolean;
	stop: string[];
	notice: string[];
	/** Events a Module waits for in this session, raised also where the resources do not name them. */
	wake: string[];
}

export const NO_ANSWER: Answer = { context: [], block: [], quiet: false, stop: [], notice: [], wake: [] };

/** What happens in a session, by kalfa's names. */
export type KalfaEvent =
	| {
			event: "session.start";
			source: "startup" | "resume" | "clear" | "compact" | "fork" | "handoff";
			continues?: string;
	  }
	| { event: "prompt.submit"; prompt: string; typed: boolean }
	| { event: "command.before"; command: string }
	| { event: "tool.after"; tool: string; durationMs?: number }
	| { event: "compact.before"; trigger: "auto" | "manual" | "handoff"; instructions?: string }
	| { event: "compact.after"; trigger: "auto" | "manual" | "handoff"; summary: string }
	| { event: "turn.end" };

async function ask<T>(command: "event" | "resources", { cwd, id, file }: AskingSession, fields: object): Promise<T> {
	const document = { ...SAID, cwd, sessionId: id, ...(file && { transcript: file }), ...fields };
	const { out, err } = await startKalfa(["setup", command], { cwd, input: JSON.stringify(document) });
	let answer: (T & { error?: string }) | undefined;
	try {
		answer = JSON.parse(out) as T & { error?: string };
	} catch {}
	if (!answer) throw new KalfaError(err.trim().split("\n")[0] || "kalfa gave no answer");
	if (answer.error) throw new KalfaError(answer.error);
	return answer;
}

export function askResources(session: AskingSession): Promise<Resources> {
	return ask<Resources>("resources", session, {});
}

export function raiseEvent(session: AskingSession, event: KalfaEvent): Promise<Answer> {
	return ask<Answer>("event", session, event);
}

/** Whether kalfa waits for the event, by what it said of its events and what it was woken for. */
export function isWanted(event: KalfaEvent, resources: Resources, woken: ReadonlySet<string>): boolean {
	if (woken.has(event.event)) return true;
	const condition = resources.events[event.event];
	if (!condition) return false;
	return condition.matches === undefined || new RegExp(condition.matches, "u").test(JSON.stringify(event));
}

/** The simple commands of a shell line, each without the variables set before it. */
function commandsIn(line: string): string[] {
	return line.split(/&&|\|\||[;|\n]/).map((command) => command.trim().replace(/^(?:\w+=\S*\s+)+/, ""));
}

/** The first of the patterns that a command of the line is, where * stands for any text. */
export function matchingPattern(line: string, patterns: readonly string[]): string | undefined {
	const commands = commandsIn(line);
	return patterns.find((pattern) => {
		const words = pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
		const test = new RegExp(`^${words.join(".*")}$`, "s");
		return commands.some((command) => test.test(command));
	});
}
