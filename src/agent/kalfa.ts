// kalfa in a session (ADR-0031): what its Modules give the agent to read, load and run, and what they refuse. Castro
// asks as the session starts, hands in what happens in it, and shows what kalfa says to you. kalfa is a program of its
// own and never holds the session up: a fault of it is told once, and the session goes on without it.
import type { ExtensionAPI, ExtensionContext, SessionStartEvent } from "@earendil-works/pi-coding-agent";
import { HANDOFF_MESSAGE } from "../history/entries.ts";
import { usesKalfa } from "../kalfa/choice.ts";
import {
	type Answer,
	type AskingSession,
	askResources,
	isWanted,
	type KalfaEvent,
	matchingPattern,
	NO_ANSWER,
	type Resources,
	raiseEvent,
} from "../kalfa/contract.ts";
import { commandVariables } from "../kalfa/program.ts";
import { log } from "../log.ts";
import { Noted } from "./look/noted.ts";
import { taskSession } from "./task-session.ts";

/** The message that brings the agent what a Module says of your prompt or of a command. */
const KALFA_MESSAGE = "castro-kalfa";

/** How long a session's first run waits for kalfa, past which it starts without its context. */
const START_WAIT_MS = 10_000;

/** What the variables that kalfa sets for the agent's commands were before, to put back when it is turned off. */
const variablesBefore = new Map<string, string | undefined>();

function setVariables(variables: Record<string, string>): void {
	for (const [name, value] of Object.entries(variables)) {
		if (!variablesBefore.has(name)) variablesBefore.set(name, process.env[name]);
		process.env[name] = value;
	}
}

function putVariablesBack(): void {
	for (const [name, value] of variablesBefore) {
		if (value === undefined) delete process.env[name];
		else process.env[name] = value;
	}
	variablesBefore.clear();
}

class KalfaSession {
	#pi: ExtensionAPI | undefined;
	#session: AskingSession | undefined;
	#resources: Resources | undefined;
	#woken: ReadonlySet<string> = new Set();
	#starting: Promise<void> = Promise.resolve();
	#withPrompt: string[] = [];
	/** What the agent reads in every request of this session. */
	context = "";

	/** Asks what this session loads and what it has to know, unless you do not use kalfa. */
	start(pi: ExtensionAPI, ctx: ExtensionContext, reason: SessionStartEvent["reason"], flag: string | undefined): void {
		this.#pi = pi;
		this.#session = undefined;
		this.#resources = undefined;
		this.#woken = new Set();
		this.#withPrompt = [];
		this.context = "";
		putVariablesBack();
		if (!usesKalfa()) return;
		const session = {
			cwd: ctx.cwd,
			id: ctx.sessionManager.getSessionId(),
			file: ctx.sessionManager.getSessionFile(),
		};
		this.#session = session;
		this.#starting = this.#begin(ctx, session, reason, flag).catch((error: Error) => {
			log("kalfa", `the session started without it: ${error.message}`);
			if (this.#session === session && ctx.hasUI) ctx.ui.notify(`kalfa: ${error.message}`, "warning");
		});
	}

	async #begin(
		ctx: ExtensionContext,
		session: AskingSession,
		reason: SessionStartEvent["reason"],
		flag: string | undefined,
	): Promise<void> {
		const began = Date.now();
		const isCurrent = () => this.#session === session;
		// A task that you named is the session's before kalfa says what the session works on.
		const said = await taskSession.applyFlag(flag);
		const [resources, answer] = await Promise.all([askResources(session), raiseEvent(session, startOf(ctx, reason))]);
		if (!isCurrent()) return;
		this.#resources = resources;
		this.#woken = new Set(answer.wake);
		setVariables({ ...commandVariables(), ...resources.env });
		this.context = answer.context.join("\n\n");
		await taskSession.refresh();
		if (!isCurrent()) return;
		taskSession.follow();
		tell(ctx, [...(said ? [said] : []), ...resources.notice, ...answer.notice]);
		const names = resources.modules.map(({ name }) => name).join(", ");
		log("kalfa", `the session has ${names || "no Module"}, after ${Date.now() - began} ms`);
	}

	/** Once kalfa answered how the session starts, or did not in time. */
	started(): Promise<void> {
		const late = new Promise<void>((resolve) => {
			setTimeout(resolve, START_WAIT_MS).unref();
		});
		return Promise.race([this.#starting, late]);
	}

	get skills(): string[] {
		return this.#resources?.skills.map(({ dir }) => dir) ?? [];
	}

	get commands(): Resources["commands"] | undefined {
		return this.#resources?.commands;
	}

	/** Hands in what happened, where a Module waits for it, and tells you what kalfa says to you. */
	async raise(ctx: ExtensionContext, event: KalfaEvent): Promise<Answer> {
		const [session, resources] = [this.#session, this.#resources];
		if (!session || !resources) return NO_ANSWER;
		try {
			if (!isWanted(event, resources, this.#woken)) return NO_ANSWER;
			const answer = await raiseEvent(session, event);
			if (this.#session !== session) return NO_ANSWER;
			this.#woken = new Set(answer.wake);
			tell(ctx, answer.notice);
			return answer;
		} catch (error) {
			log("kalfa", `${event.event} failed: ${(error as Error).message}`);
			if (ctx.hasUI) ctx.ui.notify(`kalfa: ${(error as Error).message}`, "warning");
			return NO_ANSWER;
		}
	}

	/** Asks again what the agent has to know, as its conversation starts anew from a summary. */
	async compacted(ctx: ExtensionContext): Promise<void> {
		const session = this.#session;
		const { context } = await this.raise(ctx, { event: "session.start", source: "compact" });
		if (this.#session === session && context.length > 0) this.context = context.join("\n\n");
	}

	/** Keeps text for the agent that goes along with your prompt. */
	withPrompt(context: readonly string[]): void {
		this.#withPrompt.push(...context);
	}

	takenWithPrompt(): string {
		return this.#withPrompt.splice(0).join("\n\n");
	}

	/**
	 * Has the agent read text in the run that goes on, before its next request. It is not queued, as pi takes one queued
	 * message a turn, and this would hold yours up.
	 */
	tellAgent(context: readonly string[]): void {
		const content = context.join("\n\n");
		if (content) this.#pi?.sendMessage({ customType: KALFA_MESSAGE, content, display: true }, { triggerTurn: false });
	}
}

export const kalfaSession = new KalfaSession();

/** Shows you what kalfa says, without its name before each line. */
function tell(ctx: ExtensionContext, lines: readonly string[]): void {
	if (lines.length === 0) return;
	log("kalfa", lines.join("; "));
	if (ctx.hasUI) ctx.ui.notify(lines.map((line) => line.replace(/^kalfa: /gm, "")).join("\n"), "info");
}

/** How the session starts, as kalfa names it; one that carries on from a handoff says from which. */
function startOf(ctx: ExtensionContext, reason: SessionStartEvent["reason"]): KalfaEvent {
	const entries = ctx.sessionManager.getEntries();
	const handoff = entries.find((entry) => entry.type === "custom_message" && entry.customType === HANDOFF_MESSAGE);
	const answered = entries.filter((entry) => entry.type === "message" && entry.message.role === "assistant").length;
	const from = (handoff as { details?: { from?: string } } | undefined)?.details?.from;
	// The handoff brings the last answer along, so one answer is no work of this session yet.
	if (from && answered <= 1) return { event: "session.start", source: "handoff", continues: from };
	if (reason === "fork") return { event: "session.start", source: "fork" };
	if (reason === "new") return { event: "session.start", source: "clear" };
	return { event: "session.start", source: answered > 0 ? "resume" : "startup" };
}

/** Asks you about a command that a Module wants asked first; refused where nobody can answer. */
async function mayRun(ctx: ExtensionContext, command: string, pattern: string): Promise<boolean> {
	if (!ctx.hasUI) return false;
	return await ctx.ui.confirm(
		"Run this command?",
		`${command}\n\nkalfa asks before ${pattern.replace(/\*$/, "").trim()}`,
	);
}

const isShell = (name: string): boolean => name.toLowerCase() === "bash";

/**
 * Registered before the handlers that add to your message or start the session's memory, and after the session's
 * place is known (src/agent/tasks.ts). A message that `isHeld` says waits for a continued session is raised there.
 */
export function kalfaInterface(pi: ExtensionAPI, isHeld: () => boolean): void {
	pi.registerMessageRenderer(KALFA_MESSAGE, (message, options) => {
		const text = typeof message.content === "string" ? message.content : "";
		return new Noted({ name: "kalfa", says: text.split("\n")[0], text, isOpen: options.expanded });
	});

	pi.on("session_start", (event, ctx) => {
		const flag = event.reason === "startup" ? pi.getFlag("task") : undefined;
		kalfaSession.start(pi, ctx, event.reason, typeof flag === "string" ? flag : undefined);
	});

	pi.on("resources_discover", async () => {
		await kalfaSession.started();
		return { skillPaths: kalfaSession.skills };
	});

	pi.on("input", async (event, ctx) => {
		if (isHeld()) return { action: "continue" };
		await kalfaSession.started();
		const typed = event.source === "interactive";
		const { block, stop, context } = await kalfaSession.raise(ctx, {
			event: "prompt.submit",
			prompt: event.text,
			typed,
		});
		const refused = [...block, ...stop];
		if (refused.length === 0) {
			// One sent while the agent works joins its run, which starts no other that could bring it.
			if (event.streamingBehavior) kalfaSession.tellAgent(context);
			else kalfaSession.withPrompt(context);
			return { action: "continue" };
		}
		tell(ctx, refused);
		if (typed && ctx.hasUI && !ctx.ui.getEditorText().trim()) ctx.ui.setEditorText(event.text);
		return { action: "handled" };
	});

	pi.on("before_agent_start", () => {
		const content = [taskSession.takeChosen(), kalfaSession.takenWithPrompt()].filter(Boolean).join("\n\n");
		return content ? { message: { customType: KALFA_MESSAGE, content, display: true } } : undefined;
	});

	pi.on("tool_call", async (event, ctx) => {
		if (!isShell(event.toolName)) return undefined;
		const command = String((event.input as { command?: unknown }).command ?? "");
		const { ask = [], deny = [] } = kalfaSession.commands ?? {};
		const denied = matchingPattern(command, deny);
		if (denied) return { block: true, reason: `kalfa refuses ${denied}` };
		const { block, context } = await kalfaSession.raise(ctx, { event: "command.before", command });
		kalfaSession.tellAgent(context);
		if (block.length > 0) return { block: true, reason: block.join("\n") };
		const asked = matchingPattern(command, ask);
		if (asked && !(await mayRun(ctx, command, asked)))
			return { block: true, reason: "The user did not allow this command." };
		return undefined;
	});

	pi.on("tool_result", async (event, ctx) => {
		const { context, stop } = await kalfaSession.raise(ctx, { event: "tool.after", tool: event.toolName });
		if (stop.length > 0) {
			tell(ctx, stop);
			ctx.abort();
		} else kalfaSession.tellAgent(context);
	});

	pi.on("agent_settled", (_event, ctx) => void kalfaSession.raise(ctx, { event: "turn.end" }));

	// Your own /compact, and pi's in a session without a task; a handoff, and the safety net of a session with one, have
	// their own (src/agent/handoff.ts).
	pi.on("session_before_compact", async (event, ctx) => {
		// The run may have started its task a moment ago.
		await taskSession.known();
		if (event.reason !== "manual" && taskSession.current()) return;
		const { context } = await kalfaSession.raise(ctx, {
			event: "compact.before",
			trigger: event.reason === "manual" ? "manual" : "auto",
			instructions: event.customInstructions,
		});
		// What the summary keeps is what the conversation says last.
		if (context.length > 0)
			event.preparation.messagesToSummarize.push({
				role: "user",
				content: context.join("\n\n"),
				timestamp: Date.now(),
			});
	});
	pi.on("session_compact", async (event, ctx) => {
		// The one made of a task's own record says nothing new of it.
		if (event.fromExtension) return;
		const trigger = event.reason === "manual" ? "manual" : "auto";
		await kalfaSession.raise(ctx, { event: "compact.after", trigger, summary: event.compactionEntry.summary });
		await kalfaSession.compacted(ctx);
	});
}
