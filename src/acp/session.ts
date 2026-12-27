// A session of an ACP client's: the castro that runs it, what the client is shown of it, its prompts and what it asks.
// A prompt of ACP v1 lasts until the work it started is done, so it is answered once the agent rests: after its run,
// and where a handoff held it, after the run that answers it in the continued session. Work that starts by itself, as
// when a background command ends, is shown as it happens, outside any prompt.

import { once } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import {
	type AgentContext,
	type AvailableCommand,
	type ContentBlock,
	methods,
	type PromptResponse,
	RequestError,
	type SessionConfigOption,
	type SessionModeState,
	type SessionUpdate,
	type StopReason,
} from "@agentclientprotocol/sdk";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { RpcExtensionUIRequest } from "@earendil-works/pi-coding-agent";
import type { IndexedSession } from "../history/session-index.ts";
import { log } from "../log.ts";
import type { ClientFeatures } from "./client-features.ts";
import { type Asker, askDialog, askRequest, isDialog } from "./dialogs.ts";
import {
	ACP_COMMAND,
	ACP_STATUS,
	type AcpOrder,
	type AcpReport,
	type Choices,
	type ClientMcpServer,
	requestOf,
} from "./messages.ts";
import { configOptions, orderOf, sessionModes } from "./options.ts";
import { type PiMessage, PiProcess } from "./pi-process.ts";
import { piPrompt } from "./prompt.ts";
import { type Chain, entriesOf } from "./sessions.ts";
import { Translation } from "./translation.ts";

/** Commands that open one of Castro's views, which only its terminal interface has. */
const TERMINAL_COMMANDS = new Set([ACP_COMMAND, "account", "restart", "restart-and-clear", "review", "sessions"]);

/** What the client's message box says of the commands that take something after them. */
const HINTS: Record<string, string> = {
	ask: "on or off",
	compact: "what to keep",
	handoff: "what to focus on",
	history: "words to search for",
	idea: "what you might do",
	task: "new <name> [goal], or finish",
};

/** How the last run ended. */
interface Outcome {
	stop: string;
	error?: string;
}

/** Something waiting for the agent to rest, told as it does how the last run ended. */
interface Waiting {
	/** Whether it is over, asked after each thing the agent says. */
	over: () => boolean;
	resolve: (outcome: Outcome | undefined) => void;
	reject: (error: Error) => void;
}

export interface EarlierSession {
	id: string;
	chain?: Chain;
}

/** How long the work of a session has to stop as it is closed, before its castro is ended with it. */
const CANCEL_MS = 3000;

export interface SessionOptions {
	client: AgentContext;
	features: ClientFeatures;
	cwd: string;
	/** What every castro is started with, after castro acp's own name. */
	args: readonly string[];
	servers: Record<string, ClientMcpServer>;
	/** The session to open again, by the id the client has for it; without a chain, it has nothing in it yet. */
	earlier?: EarlierSession;
	/** Called once its castro is gone, with why, unless it was closed; it may be before the session is open. */
	onGone(session: AcpSession, why: string | undefined): void;
}

export class AcpSession {
	readonly #client: AgentContext;
	readonly #features: ClientFeatures;
	readonly #cwd: string;
	readonly #pi: PiProcess;
	readonly #translation: Translation;
	#id = "";
	/** The updates held until the client knows the session, as those of its start come before its id. */
	#held: SessionUpdate[] | undefined = [];
	#known: () => void = () => {};
	/** Until then nothing is asked either, as by an extension while the session starts. */
	readonly #whenKnown = new Promise<void>((resolve) => {
		this.#known = resolve;
	});
	#choices: Choices | undefined;
	#untrusted = false;
	#commands: { name: string; extension: boolean }[] = [];
	readonly #waiting = new Set<Waiting>();
	/** Whether pi runs, whether a handoff is under way, and whether a run is about to start by itself. */
	#running = false;
	#handingOff = false;
	#startsRun = false;
	#runs = 0;
	#outcome: Outcome | undefined;
	/** How many prompts wait for the run that answers them. */
	#prompts = 0;
	/** How many prompts run a command, whose notices are its answer. */
	#answering = 0;
	/** Whether pi compacts the context, during which it takes no prompt. */
	#compacting = false;
	/** The questions open in the client, or waiting for it to know the session, with whether a run asked each. */
	readonly #questions = new Map<AbortController, { inRun: boolean }>();

	private constructor({ client, features, cwd, args, earlier, onGone }: SessionOptions) {
		this.#client = client;
		this.#features = features;
		this.#cwd = cwd;
		this.#translation = new Translation({ cwd, features, send: (update) => this.#send(update) });
		const file = earlier?.chain?.at(-1)?.file;
		const reopened = file ? ["--session", file] : earlier ? ["--session-id", earlier.id] : [];
		this.#pi = new PiProcess({
			client: features.name,
			cwd,
			args: [...args, ...reopened],
			onMessage: (message) => this.#heard(message),
			onGone: (why) => {
				for (const waiting of this.#waiting) {
					if (why) waiting.reject(new Error(why));
					else waiting.resolve(undefined);
				}
				this.#waiting.clear();
				this.#stopQuestions();
				if (why) log("acp", `the session ${this.#id} ended: ${why}`);
				onGone(this, why);
			},
		});
	}

	/** Starts castro for a new session, or one the client opens again; fails when there is no model to work with. */
	static async open(options: SessionOptions): Promise<AcpSession> {
		const session = new AcpSession(options);
		try {
			if (Object.keys(options.servers).length > 0) await session.#order({ mcpServers: options.servers });
			const state = await session.#pi.command({ type: "get_state" });
			session.#id = options.earlier?.id ?? state.sessionId;
			if (!options.earlier?.chain && !session.#choices?.model) {
				throw RequestError.authRequired(undefined, "run castro in a terminal and log in with /login");
			}
			const { commands } = await session.#pi.command({ type: "get_commands" });
			session.#commands = commands.map(({ name, source }) => ({ name, extension: source === "extension" }));
			session.#send({
				sessionUpdate: "available_commands_update",
				availableCommands: [
					{ name: "compact", description: "Compact the session's context into a summary" },
					...commands
						.filter(({ name }) => !TERMINAL_COMMANDS.has(name))
						.map(({ name, description }) => ({ name, description: description ?? name })),
				].map((command): AvailableCommand => {
					const hint = HINTS[command.name];
					return hint ? { ...command, input: { hint } } : command;
				}),
			});
			return session;
		} catch (error) {
			void session.close();
			throw error;
		}
	}

	get id(): string {
		return this.#id;
	}

	/** What the client is told of the session as it opens it. */
	get setup(): { configOptions: SessionConfigOption[]; modes?: SessionModeState } {
		const choices = this.#choices;
		return choices ? { configOptions: configOptions(choices), modes: sessionModes(choices) } : { configOptions: [] };
	}

	/** Whether pi left out what the project brings of its own, as nobody has said yet whether to trust it. */
	get untrusted(): boolean {
		return this.#untrusted;
	}

	/** Keeps whether you trust the project, which holds for the castro started next. */
	trust(trust: boolean): Promise<void> {
		return this.#order({ trust });
	}

	/** Shows the client what came before it knew the session, and all from now on. */
	begin(): void {
		// What it chooses from is in the answer that opened it.
		const held = (this.#held ?? []).filter(
			({ sessionUpdate }) => sessionUpdate !== "config_option_update" && sessionUpdate !== "current_mode_update",
		);
		this.#held = undefined;
		for (const update of held) this.#send(update);
		this.#known();
	}

	/** Shows the whole conversation of the session and those before it, each until it handed off. */
	replay(chain: readonly IndexedSession[]): void {
		const held = this.#held;
		this.#held = undefined;
		for (const { file } of chain) for (const entry of entriesOf(file)) this.#translation.entry(entry);
		this.#translation.replayed();
		this.#held = held;
		this.begin();
	}

	#send(update: SessionUpdate): void {
		if (this.#held) {
			this.#held.push(update);
			return;
		}
		this.#client
			.notify(methods.client.session.update, { sessionId: this.#id, update })
			.catch((error: Error) => log("acp", `an update did not reach ${this.#features.name}: ${error.message}`));
	}

	#heard(message: PiMessage): void {
		switch (message.type) {
			case "extension_ui_request":
				this.#extension(message);
				break;
			case "extension_error":
				log("acp", `an extension failed: ${message.error}`);
				break;
			case "agent_start":
				this.#running = true;
				this.#startsRun = false;
				this.#outcome = undefined;
				break;
			case "agent_end": {
				const last = message.messages.findLast((each) => each.role === "assistant");
				if (last) this.#outcome = { stop: last.stopReason, ...(last.errorMessage ? { error: last.errorMessage } : {}) };
				break;
			}
			case "agent_settled":
				this.#translation.event(message);
				this.#running = false;
				this.#runs++;
				// Those a stopped run left open; one asked outside it stays.
				this.#stopQuestions((question) => question.inRun);
				// Why a run failed is the answer to its prompt, or told where it had none; a handoff says so itself.
				if (this.#outcome?.stop === "error" && this.#prompts === 0 && !this.#handingOff) {
					this.#translation.notice("error", this.#outcome.error ?? "The run failed");
				}
				break;
			case "compaction_start":
			case "compaction_end":
				this.#compacting = message.type === "compaction_start";
				this.#translation.event(message);
				break;
			default:
				this.#translation.event(message);
		}
		this.#look();
	}

	/** Tells what waits for something that is over now. */
	#look(): void {
		for (const waiting of this.#waiting) {
			if (!waiting.over()) continue;
			this.#waiting.delete(waiting);
			waiting.resolve(this.#outcome);
		}
	}

	#reported(report: AcpReport): void {
		if (report.report === "choices") this.#choices = report.choices;
		if (report.report === "untrusted") this.#untrusted = true;
		if (report.report === "handing-off") this.#handingOff = true;
		if (report.report === "handed-off") {
			this.#handingOff = false;
			this.#startsRun = report.goesOn;
			// The messages held for the continued session reach it as one, which the client shows already.
			if (report.goesOn) this.#translation.expectYours();
		}
		this.#translation.report(report);
	}

	#extension(request: RpcExtensionUIRequest): void {
		if (request.method === "setStatus") {
			if (request.statusKey === ACP_STATUS && request.statusText) {
				this.#reported(JSON.parse(request.statusText) as AcpReport);
			}
		} else if (request.method === "notify") {
			if (this.#answering > 0) this.#translation.say(request.message);
			else this.#translation.notice(request.notifyType ?? "info", request.message);
		} else if (isDialog(request)) {
			void this.#ask(request);
		}
	}

	async #ask(dialog: Extract<RpcExtensionUIRequest, { method: "select" | "confirm" | "input" | "editor" }>) {
		const stop = new AbortController();
		this.#questions.set(stop, { inRun: this.#running });
		const { id } = dialog;
		try {
			await Promise.race([this.#whenKnown, once(stop.signal, "abort")]);
			stop.signal.throwIfAborted();
			const asker = this.#asker(stop.signal);
			const request = dialog.method === "input" ? requestOf(dialog.placeholder) : undefined;
			const answer = request
				? await askRequest(asker, dialog.title, request).then((given) => given && { value: JSON.stringify(given) })
				: await askDialog(asker, dialog);
			this.#pi.answer(
				answer
					? { type: "extension_ui_response", id, ...answer }
					: { type: "extension_ui_response", id, cancelled: true },
			);
		} catch (error) {
			if (!stop.signal.aborted) log("acp", `${this.#features.name} did not ask: ${(error as Error).message}`);
			this.#pi.answer({ type: "extension_ui_response", id, cancelled: true });
		} finally {
			this.#questions.delete(stop);
		}
	}

	#asker(cancellationSignal: AbortSignal): Asker {
		const options = { cancellationSignal, stopWaitingOnCancel: true };
		return {
			forms: this.#features.forms,
			form: async (message, requestedSchema, toolCallId) => {
				const response = await this.#client.request(
					methods.client.elicitation.create,
					{ mode: "form", sessionId: this.#id, ...(toolCallId ? { toolCallId } : {}), message, requestedSchema },
					options,
				);
				return response.action === "accept"
					? ((response as { content?: Record<string, string | number | boolean | string[]> | null }).content ?? {})
					: undefined;
			},
			permission: async (toolCall, choices) => {
				const { outcome } = await this.#client.request(
					methods.client.session.requestPermission,
					{ sessionId: this.#id, toolCall, options: choices },
					options,
				);
				// Only an answer that was offered counts as one.
				return outcome.outcome === "selected" && choices.some(({ optionId }) => optionId === outcome.optionId)
					? outcome.optionId
					: undefined;
			},
		};
	}

	#stopQuestions(which: (question: { inRun: boolean }) => boolean = () => true): void {
		for (const [stop, question] of this.#questions) if (which(question)) stop.abort();
	}

	/** Has the agent do something only Castro can, which is done once this resolves. */
	async #order(order: AcpOrder): Promise<void> {
		await this.#pi.command({ type: "prompt", message: `/${ACP_COMMAND} ${JSON.stringify(order)}` });
	}

	/** Waits until something is over, looking at it at once and after each thing the agent says. */
	#until(over: () => boolean): Promise<Outcome | undefined> {
		if (over()) return Promise.resolve(this.#outcome);
		return new Promise((resolve, reject) => this.#waiting.add({ over, resolve, reject }));
	}

	/** Whether nothing goes on in the session, nor is about to. */
	#rests(): boolean {
		return !this.#running && !this.#handingOff && !this.#startsRun;
	}

	#cancelled = 0;

	/** Gives pi a prompt; resolves as pi has taken it, with what it is over with. */
	async #give(
		message: string,
		images: ImageContent[],
		isCommand: boolean,
	): Promise<{ over: Promise<Outcome | undefined> }> {
		let over: Promise<Outcome | undefined> = Promise.resolve(undefined);
		if (isCommand) this.#answering++;
		try {
			await this.#pi.command(
				{ type: "prompt", message, images, streamingBehavior: "steer" },
				// As the answer is read, before what pi does with the prompt is heard.
				({ disposition }) => {
					const ran = this.#runs;
					if (disposition === "handled") over = this.#until(() => this.#rests());
					else {
						this.#translation.expectYours();
						over = this.#until(() => this.#runs > ran && !this.#startsRun);
					}
				},
			);
		} finally {
			if (isCommand) this.#answering--;
		}
		return { over };
	}

	async prompt(blocks: readonly ContentBlock[]): Promise<PromptResponse> {
		const cancelledBefore = this.#cancelled;
		const { message, images } = piPrompt(blocks, this.#cwd);
		const [, name] = /^\/(\S+)/.exec(message) ?? [];
		if (this.#compacting) await this.#until(() => !this.#compacting).catch(() => undefined);
		if (name === "compact") return this.#compact(message.slice("/compact".length).trim(), cancelledBefore);
		const isCommand = this.#commands.some((each) => each.extension && each.name === name);
		if (!isCommand) this.#prompts++;
		let outcome: Outcome | undefined;
		try {
			const { over } = await this.#give(message, images, isCommand);
			outcome = await over;
		} catch (error) {
			if (this.#cancelled === cancelledBefore) throw new RequestError(-32603, (error as Error).message);
		} finally {
			if (!isCommand) this.#prompts--;
		}
		// The last run is the answer to a prompt, but not to a command, which may have started none.
		return { stopReason: this.#stopReason(isCommand ? undefined : outcome, cancelledBefore) };
	}

	async #compact(customInstructions: string, cancelledBefore: number): Promise<PromptResponse> {
		try {
			await this.#pi.command({ type: "compact", ...(customInstructions ? { customInstructions } : {}) });
			if (!this.#features.compaction) this.#translation.say("Compacted the session's context.");
		} catch (error) {
			if (this.#cancelled === cancelledBefore) this.#translation.say((error as Error).message);
		}
		return { stopReason: this.#stopReason(undefined, cancelledBefore) };
	}

	#stopReason(outcome: Outcome | undefined, cancelledBefore: number): StopReason {
		if (this.#cancelled > cancelledBefore || outcome?.stop === "aborted") return "cancelled";
		if (outcome?.stop === "error") throw new RequestError(-32603, outcome.error ?? "The run failed");
		return outcome?.stop === "length" ? "max_tokens" : "end_turn";
	}

	/** Stops the run, with the messages queued for it and the questions it asks, as Esc does in a terminal. */
	async cancel(): Promise<void> {
		this.#cancelled++;
		this.#stopQuestions();
		await this.#pi.command({ type: "clear_queue" });
		await this.#pi.command({ type: "abort" });
		// A run that was about to start by itself, and never did, holds no prompt.
		if (!this.#running) this.#startsRun = false;
		this.#look();
	}

	/** Sets a config option; resolves with every option as it is then, or undefined for one it does not offer. */
	async choose(option: string, value: unknown): Promise<SessionConfigOption[] | undefined> {
		const order = this.#choices && orderOf(this.#choices, option, value);
		if (!order) return undefined;
		await this.#order(order);
		return this.setup.configOptions;
	}

	/** Ends the session, cancelling what it works on. */
	async close(): Promise<void> {
		const cancelled = this.cancel().catch(() => undefined);
		if (this.#waiting.size > 0) await Promise.race([cancelled, sleep(CANCEL_MS, undefined, { ref: false })]);
		await this.#pi.stop();
	}
}
