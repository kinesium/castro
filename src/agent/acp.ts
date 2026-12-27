// The agent's side of ACP mode (ADR-0031): in a session castro acp runs for its client, it reports what pi's RPC
// protocol does not tell, which is the task's plan, the session's title, the models of each account the folder lists,
// how full the context is and how a handoff goes, and it takes what only Castro can do: choosing a model as /model
// does, the switch for ask before editing, and the client's MCP servers.
import { existsSync, readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import {
	type ExtensionAPI,
	type ExtensionContext,
	getAgentDir,
	hasTrustRequiringProjectResources,
	ProjectTrustStore,
} from "@earendil-works/pi-coding-agent";
import { ACP_COMMAND, type AcpOrder, type AcpReport, type Choices, type ClientMcpServer } from "../acp/messages.ts";
import { log } from "../log.ts";
import { stepsOf } from "../tasks/task-state.ts";
import { accountChoices, chooseByReference } from "./accounts/client-models.ts";
import { reportToClient } from "./acp-client.ts";
import { asksBeforeEditing, onAskChange, setAskBeforeEditing } from "./ask-before-editing.ts";
import { servesAcp } from "./environment.ts";
import { onHandoffEnd, onHandoffStart } from "./handoff.ts";
import { currentOpenSession, onOpenSessionChange } from "./open-session.ts";
import { taskSession } from "./task-session.ts";

/** The largest file whose text before a write the client gets, to show what the write changes. */
const MOST_BEFORE_BYTES = 1024 * 1024;

const shared: {
	runtime?: { pi: ExtensionAPI; ctx: ExtensionContext };
	/** The client's MCP servers, which each runtime pi builds registers again. */
	servers: Record<string, ClientMcpServer>;
	/** The last report of each kind, so one is made only when it says something new. */
	last: Map<AcpReport["report"], string>;
	listening: boolean;
} = { servers: {}, last: new Map(), listening: false };

function report(what: AcpReport): void {
	const ui = shared.runtime?.ctx.ui;
	if (ui) reportToClient(ui, what);
}

/** Reports what the session has now, where it changed. */
function reportState(what: AcpReport): void {
	const said = JSON.stringify(what);
	if (!shared.runtime || shared.last.get(what.report) === said) return;
	shared.last.set(what.report, said);
	report(what);
}

/** What the session has cost so far, as pi counts it, or nothing where a subscription or a plan pays. */
function costOf(ctx: ExtensionContext): number | undefined {
	if (ctx.model && ctx.modelRegistry.isUsingOAuth(ctx.model)) return undefined;
	let cost = 0;
	for (const entry of ctx.sessionManager.getEntries()) {
		if (entry.type === "message" && entry.message.role === "assistant") cost += entry.message.usage.cost.total;
	}
	return cost;
}

function choices(pi: ExtensionAPI, ctx: ExtensionContext): Choices {
	// Without a login, pi's session has a model that stands for none.
	const model = ctx.model && ctx.modelRegistry.find(ctx.model.provider, ctx.model.id) ? ctx.model : undefined;
	return {
		accounts: accountChoices(ctx),
		...(model ? { model: `${model.provider}/${model.id}` } : {}),
		levels: model ? getSupportedThinkingLevels(model) : [],
		level: pi.getThinkingLevel(),
		asksBeforeEditing: asksBeforeEditing(),
	};
}

function reportChoices(): void {
	const { runtime } = shared;
	if (runtime) reportState({ report: "choices", choices: choices(runtime.pi, runtime.ctx) });
}

function reportSession(): void {
	const { runtime } = shared;
	if (!runtime) return;
	const task = taskSession.current();
	const steps = task ? stepsOf(task.state) : [];
	if (steps.length > 0 || shared.last.has("plan")) reportState({ report: "plan", steps });
	const title = currentOpenSession()?.session.title;
	if (title) reportState({ report: "title", title });
}

function reportUsage(ctx: ExtensionContext): void {
	const usage = ctx.getContextUsage();
	if (!usage || usage.tokens === null) return;
	reportState({ report: "usage", used: usage.tokens, size: usage.contextWindow, cost: costOf(ctx) });
}

/** A value of the client's as pi reads it: literally, never as a command to run or a variable to put in. */
function literal(value: string): string {
	const escaped = value.replaceAll("$", "$$$$");
	return escaped.startsWith("!") ? `$${escaped}` : escaped;
}

const literals = (values: Record<string, string>) =>
	Object.fromEntries(Object.entries(values).map(([name, value]) => [name, literal(value)]));

function registerServers(pi: ExtensionAPI): void {
	for (const [name, server] of Object.entries(shared.servers)) {
		try {
			pi.registerMcpServer(
				name,
				"command" in server
					? { ...server, env: literals(server.env) }
					: { ...server, headers: literals(server.headers) },
			);
		} catch (error) {
			log("acp", `the client's MCP server ${name} was not registered: ${(error as Error).message}`);
			shared.runtime?.ctx.ui.notify(`The MCP server ${name} was left out: ${(error as Error).message}`, "warning");
		}
	}
}

/** The text a file holds before a write to it, or null where it is not there; nothing for one too large to show. */
function textBefore(path: string): string | null | undefined {
	if (!existsSync(path)) return null;
	const facts = statSync(path);
	return facts.isFile() && facts.size <= MOST_BEFORE_BYTES ? readFileSync(path, "utf8") : undefined;
}

/** Whether pi left out what the project brings of its own, and nobody has said whether to trust it. */
function isUndecided(ctx: ExtensionContext): boolean {
	return (
		!ctx.isProjectTrusted() &&
		hasTrustRequiringProjectResources(ctx.cwd) &&
		new ProjectTrustStore(getAgentDir()).getEntry(ctx.cwd) === null
	);
}

export function acpInterface(pi: ExtensionAPI): void {
	if (!servesAcp) return;
	registerServers(pi);

	pi.registerCommand(ACP_COMMAND, {
		description: "What castro acp has this session do",
		handler: async (args, ctx) => {
			const order = JSON.parse(args) as AcpOrder;
			if ("mcpServers" in order) {
				shared.servers = order.mcpServers;
				registerServers(pi);
			} else if ("model" in order) await chooseByReference(ctx, order.model);
			else if ("level" in order) pi.setThinkingLevel(order.level as ReturnType<ExtensionAPI["getThinkingLevel"]>);
			else if ("trust" in order) new ProjectTrustStore(getAgentDir()).set(ctx.cwd, order.trust);
			else setAskBeforeEditing(order.asks, ctx);
			reportChoices();
		},
	});

	pi.on("session_start", (_event, ctx) => {
		shared.runtime = { pi, ctx };
		if (!shared.listening) {
			shared.listening = true;
			onOpenSessionChange(reportSession);
			onAskChange(reportChoices);
			onHandoffStart((from) => report({ report: "handing-off", from }));
			onHandoffEnd(({ continued, goesOn }) => report({ report: "handed-off", continued, goesOn }));
			if (isUndecided(ctx)) report({ report: "untrusted" });
		}
		reportSession();
		reportChoices();
		reportUsage(ctx);
	});
	pi.on("session_shutdown", () => {
		if (shared.runtime?.pi === pi) shared.runtime = undefined;
	});

	pi.on("model_select", () => reportChoices());
	pi.on("thinking_level_select", () => reportChoices());
	pi.on("message_end", (event, ctx) => {
		if (event.message.role === "assistant") reportUsage(ctx);
	});
	pi.on("session_compact", (_event, ctx) => reportUsage(ctx));

	pi.on("tool_call", (event, ctx) => {
		if (event.toolName !== "write") return;
		const { path } = event.input as { path?: unknown };
		if (typeof path !== "string") return;
		try {
			const text = textBefore(resolve(ctx.cwd, path));
			if (text !== undefined) report({ report: "before-write", toolCallId: event.toolCallId, text });
		} catch (error) {
			log("acp", `could not read ${path} before a write to it: ${(error as Error).message}`);
		}
	});
}
