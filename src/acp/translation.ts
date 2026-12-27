// What the agent does in a session, as an ACP client shows it: pi's events and Castro's reports become the client's
// session updates, and so do the entries of a session file, as a client opens an earlier session. It only translates:
// it asks nothing and knows of no process.
import { randomUUID } from "node:crypto";
import type { SessionUpdate, ToolCallContent } from "@agentclientprotocol/sdk";
import type { JsonAgentSessionEvent } from "@earendil-works/pi-coding-agent";
import { trailingLocationLine } from "../agent/location-line.ts";
import { BACKGROUND_MESSAGE, type BackgroundEndDetails, HANDOFF_MESSAGE } from "../history/entries.ts";
import { isObject, type Json, textOf } from "../history/session-facts.ts";
import type { ClientFeatures } from "./client-features.ts";
import type { AcpReport, Choices, PlanStep } from "./messages.ts";
import { configOptions, sessionModes } from "./options.ts";
import {
	callContent,
	commandOutput,
	exitCode,
	fenced,
	gained,
	resultContent,
	resultText,
	type ToolResult,
	textContent,
	toolKind,
	toolLocations,
	toolTitle,
} from "./tool-calls.ts";

type Args = Record<string, unknown>;

interface Call {
	name: string;
	args: Args;
	/** What its terminal shows so far, for a command in a client that shows terminals. */
	terminal?: string;
	/** What a file held before the write, once the agent has said. */
	before?: string | null;
}

export interface TranslationOptions {
	cwd: string;
	features: Pick<ClientFeatures, "notices" | "compaction" | "terminals">;
	send(update: SessionUpdate): void;
}

/** Whether a custom message is Castro's own, told to the agent and shown in the terminal alone. */
const isCastros = (type: unknown) => typeof type === "string" && type.startsWith("castro-");

export class Translation {
	readonly #cwd: string;
	readonly #features: TranslationOptions["features"];
	readonly #send: (update: SessionUpdate) => void;
	/** The message whose text streams now. */
	#message = randomUUID() as string;
	/** The calls under way, by their ids. */
	readonly #calls = new Map<string, Call>();
	/** Your messages the client sent, which it shows itself, still to come back as the agent takes them. */
	#yours = 0;
	/** The handoff whose turn runs, by the session that hands off. */
	#handoff: string | undefined;
	#compaction: string | undefined;

	constructor({ cwd, features, send }: TranslationOptions) {
		this.#cwd = cwd;
		this.#features = features;
		this.#send = send;
	}

	/** Takes so many more messages of yours as shown by the client already. */
	expectYours(count = 1): void {
		this.#yours += count;
	}

	#text(kind: "agent_message_chunk" | "agent_thought_chunk", text: string, messageId = this.#message): void {
		if (text) this.#send({ sessionUpdate: kind, messageId, content: { type: "text", text } });
	}

	/** Shows a text of Castro's in the conversation, as a command's answer, with the lines of a longer one kept. */
	say(text: string): void {
		this.#text("agent_message_chunk", `${text.includes("\n") ? fenced(text) : text}\n\n`, randomUUID());
	}

	/** Tells of something that is no part of the conversation; a client without notices gets what matters as text. */
	notice(severity: "info" | "warning" | "error", text: string): void {
		const [title = "", ...rest] = text.trim().split("\n");
		if (this.#features.notices) {
			const description = rest.join("\n").trim();
			this.#send({ sessionUpdate: "notice", severity, title, ...(description ? { description } : {}) });
		} else if (severity !== "info") this.say(text.trim());
	}

	event(event: JsonAgentSessionEvent): void {
		switch (event.type) {
			case "message_start":
				this.#messageStarted(event.message as unknown as Json);
				return;
			case "message_update":
				this.#streamed(event.assistantMessageEvent as unknown as Json);
				return;
			case "tool_execution_start": {
				const call = this.#call(event.toolCallId, event.toolName, event.args as Args);
				// Its arguments as the tool got them, where another extension changed them.
				call.args = (event.args ?? call.args) as Args;
				this.#send({ sessionUpdate: "tool_call_update", toolCallId: event.toolCallId, status: "in_progress" });
				return;
			}
			case "tool_execution_update":
				this.#commandWrote(event.toolCallId, resultText(event.partialResult as ToolResult));
				return;
			case "tool_execution_end":
				this.#ended(event.toolCallId, event.toolName, event.result as ToolResult, event.isError);
				return;
			case "agent_settled":
				this.#leaveCalls();
				// What was queued for the run is taken or dropped by now.
				this.#yours = 0;
				return;
			case "compaction_start":
				this.#compaction = randomUUID();
				this.#renewal(this.#compaction, { status: "in_progress" });
				return;
			case "compaction_end": {
				const id = this.#compaction ?? randomUUID();
				this.#compaction = undefined;
				if (event.result) this.#renewal(id, { status: "completed", summary: event.result.summary });
				else if (event.aborted) this.#renewal(id, { status: "cancelled" });
				else this.#renewal(id, { status: "failed", error: event.errorMessage ?? "Compacting failed" });
				return;
			}
			case "auto_retry_start":
				this.notice(
					"warning",
					`${event.errorMessage.split("\n")[0]}\nTrying again in ${Math.ceil(event.delayMs / 1000)} s, ${event.attempt} of ${event.maxAttempts}`,
				);
				return;
		}
	}

	report(report: AcpReport): void {
		switch (report.report) {
			case "untrusted":
				this.notice(
					"warning",
					"This project's own settings, skills and extensions are left out\nRun castro in its folder once to say whether you trust them",
				);
				return;
			case "title":
				this.#send({ sessionUpdate: "session_info_update", title: report.title });
				return;
			case "plan":
				this.#plan(report.steps);
				return;
			case "choices":
				this.#choices(report.choices);
				return;
			case "usage": {
				const { used, size, cost } = report;
				this.#send({
					sessionUpdate: "usage_update",
					used,
					size,
					...(cost ? { cost: { amount: cost, currency: "USD" } } : {}),
				});
				return;
			}
			case "handing-off":
				this.#handoff = report.from;
				if (this.#features.compaction) this.#renewal(report.from, { status: "in_progress" });
				else this.say("Handing off to a continued session…");
				return;
			case "handed-off": {
				const from = this.#handoff;
				this.#handoff = undefined;
				if (from) this.#renewal(from, { status: report.continued ? "completed" : "cancelled" });
				return;
			}
			case "before-write": {
				const call = this.#calls.get(report.toolCallId);
				if (!call) return;
				call.before = report.text;
				const content = callContent(call.name, call.args, this.#cwd, report.text);
				this.#send({ sessionUpdate: "tool_call_update", toolCallId: report.toolCallId, content });
				return;
			}
		}
	}

	#choices(choices: Choices): void {
		this.#send({ sessionUpdate: "config_option_update", configOptions: configOptions(choices) });
		this.#send({ sessionUpdate: "current_mode_update", currentModeId: sessionModes(choices).currentModeId });
	}

	/** The task's plan, its first open step the one under way. */
	#plan(steps: readonly PlanStep[]): void {
		const next = steps.findIndex((step) => !step.done);
		this.#send({
			sessionUpdate: "plan",
			entries: steps.map(({ text, done }, index) => ({
				content: text,
				priority: "medium",
				status: done ? "completed" : index === next ? "in_progress" : "pending",
			})),
		});
	}

	/** Where the session's context is renewed, by a handoff or pi's compaction. */
	#renewal(
		compactionId: string,
		renewal: { status: "in_progress" | "completed" | "failed" | "cancelled"; summary?: string; error?: string },
	): void {
		if (!this.#features.compaction) return;
		const { status, summary, error } = renewal;
		this.#send({
			sessionUpdate: "compaction_update",
			compactionId,
			status,
			...(summary ? { summary: [{ type: "text", text: summary }] } : {}),
			...(error ? { error } : {}),
		});
	}

	#messageStarted(message: Json): void {
		this.#message = randomUUID();
		if (message.role === "user") {
			if (this.#yours > 0) this.#yours--;
			else this.#userMessage(message.content);
		} else if (message.role === "custom" && message.display) this.#customMessage(message);
	}

	/** A message of yours the client has not shown, as one sent from the orchestrator or one of an earlier session. */
	#userMessage(content: unknown): void {
		const messageId = randomUUID();
		let text = textOf(content);
		// Where you were in Casterm's editor is the agent's to know.
		const location = trailingLocationLine(text);
		if (location) text = text.slice(0, text.lastIndexOf(location)).trimEnd();
		if (text) this.#send({ sessionUpdate: "user_message_chunk", messageId, content: { type: "text", text } });
		for (const part of Array.isArray(content) ? (content as Json[]) : []) {
			if (part.type !== "image" || typeof part.data !== "string" || typeof part.mimeType !== "string") continue;
			const { data, mimeType } = part as { data: string; mimeType: string };
			this.#send({ sessionUpdate: "user_message_chunk", messageId, content: { type: "image", data, mimeType } });
		}
	}

	#customMessage(message: Json): void {
		if (message.customType === BACKGROUND_MESSAGE && isObject(message.details)) {
			const { id, said, command } = message.details as unknown as BackgroundEndDetails;
			this.#text("agent_message_chunk", `Background command ${id} ${said}: \`${command}\`\n\n`, randomUUID());
		} else if (!isCastros(message.customType)) {
			this.#text("agent_message_chunk", `${textOf(message.content)}\n\n`, randomUUID());
		}
	}

	#streamed(event: Json): void {
		switch (event.type) {
			case "text_delta":
				this.#answered(event.delta as string);
				return;
			case "thinking_delta":
				this.#text("agent_thought_chunk", event.delta as string);
				return;
			case "toolcall_start":
				// A command's terminal is named after it as it is made, so it waits for the whole command.
				if (event.toolName !== "bash") this.#call(event.id as string, event.toolName as string);
				return;
			case "toolcall_end": {
				const { id, name, arguments: args } = event.toolCall as { id: string; name: string; arguments: Args };
				this.#call(id, name, args);
				return;
			}
		}
	}

	/** A part of the agent's answer, which in a handoff's turn is the handoff. */
	#answered(text: string): void {
		if (!this.#handoff || !this.#features.compaction) this.#text("agent_message_chunk", text);
		else {
			this.#send({
				sessionUpdate: "compaction_summary_chunk",
				compactionId: this.#handoff,
				content: { type: "text", text },
			});
		}
	}

	/** The call by its id, shown as it is first heard of and again once its arguments are whole. */
	#call(id: string, name: string, args?: Args): Call {
		const known = this.#calls.get(id);
		if (known && (!args || Object.keys(known.args).length > 0)) return known;
		const call: Call = { name, args: args ?? {} };
		this.#calls.set(id, call);
		const shown = args
			? {
					title: toolTitle(name, args, this.#cwd),
					locations: toolLocations(args, this.#cwd),
					content: callContent(name, args, this.#cwd),
					// What an edit changes is its diff's to show.
					...(toolKind(name) === "edit" ? {} : { rawInput: args }),
				}
			: { title: toolTitle(name, {}, this.#cwd) };
		if (known) {
			this.#send({ sessionUpdate: "tool_call_update", toolCallId: id, ...shown });
			return call;
		}
		if (name === "bash" && this.#features.terminals) {
			call.terminal = "";
			this.#send({
				sessionUpdate: "tool_call",
				toolCallId: id,
				name,
				kind: toolKind(name),
				status: "pending",
				...shown,
				content: [{ type: "terminal", terminalId: id }],
				_meta: { terminal_info: { terminal_id: id, cwd: this.#cwd } },
			});
			return call;
		}
		this.#send({
			sessionUpdate: "tool_call",
			toolCallId: id,
			name,
			kind: toolKind(name),
			status: "pending",
			...shown,
		});
		return call;
	}

	/** Shows what a command wrote since, in the terminal the client gives it. */
	#commandWrote(id: string, now: string): void {
		const call = this.#calls.get(id);
		if (call?.terminal === undefined) return;
		const data = gained(call.terminal, now);
		if (!data) return;
		call.terminal = now;
		this.#send({
			sessionUpdate: "tool_call_update",
			toolCallId: id,
			_meta: { terminal_output: { terminal_id: id, data } },
		});
	}

	#ended(id: string, name: string, result: ToolResult, failed: boolean): void {
		const call = this.#calls.get(id) ?? this.#call(id, name, {});
		const status = failed ? "failed" : "completed";
		if (call.terminal !== undefined) {
			const said = resultText(result);
			this.#commandWrote(id, commandOutput(said));
			this.#calls.delete(id);
			const code = exitCode(said, failed);
			this.#send({
				sessionUpdate: "tool_call_update",
				toolCallId: id,
				status,
				_meta: { terminal_exit: { terminal_id: id, exit_code: code, signal: null } },
			});
			return;
		}
		this.#calls.delete(id);
		const found = resultContent(name, result, failed);
		// An edit that failed keeps what it was to change above why it was not made.
		const shown: ToolCallContent[] | undefined =
			found && toolKind(name) === "edit" ? [...callContent(name, call.args, this.#cwd, call.before), ...found] : found;
		const line = isObject(result.details) ? result.details.firstChangedLine : undefined;
		const [location] = toolLocations(call.args, this.#cwd);
		this.#send({
			sessionUpdate: "tool_call_update",
			toolCallId: id,
			status,
			...(shown ? { content: shown } : {}),
			...(location && typeof line === "number" ? { locations: [{ ...location, line }] } : {}),
		});
	}

	/** Closes the calls that never ran, as those of an answer that was stopped or tried again. */
	#leaveCalls(): void {
		for (const [id, call] of this.#calls) {
			this.#send({
				sessionUpdate: "tool_call_update",
				toolCallId: id,
				status: "failed",
				...(call.terminal === undefined
					? {}
					: { _meta: { terminal_exit: { terminal_id: id, exit_code: null, signal: null } } }),
			});
		}
		this.#calls.clear();
	}

	/** Shows an entry of an earlier session's file, as it was shown while it ran. */
	entry(entry: Json): void {
		if (entry.type === "compaction" && typeof entry.summary === "string") {
			this.#renewal(typeof entry.id === "string" ? entry.id : randomUUID(), {
				status: "completed",
				summary: entry.summary,
			});
			return;
		}
		if (entry.type === "custom_message") {
			if (entry.customType === HANDOFF_MESSAGE) {
				this.#renewal(randomUUID(), { status: "completed", summary: textOf(entry.content) });
			} else if (entry.display) this.#customMessage(entry);
			return;
		}
		if (entry.type !== "message" || !isObject(entry.message)) return;
		const { message } = entry;
		this.#message = randomUUID();
		switch (message.role) {
			case "user":
				this.#userMessage(message.content);
				return;
			case "assistant":
				for (const part of Array.isArray(message.content) ? (message.content as Json[]) : []) {
					if (part.type === "text") this.#text("agent_message_chunk", part.text as string);
					else if (part.type === "thinking") this.#text("agent_thought_chunk", part.thinking as string);
					else if (part.type === "toolCall") this.#call(part.id as string, part.name as string, part.arguments as Args);
				}
				return;
			case "toolResult": {
				// The pictures a call showed, as screenshots, would be most of what a long session sends again.
				const content = (message.content as { type: string }[]).map((part) =>
					part.type === "image" ? { type: "text", text: "(a picture)" } : part,
				);
				this.#ended(
					message.toolCallId as string,
					message.toolName as string,
					{ content, details: message.details },
					message.isError === true,
				);
				return;
			}
			case "bashExecution":
				this.#send({
					sessionUpdate: "tool_call",
					toolCallId: randomUUID(),
					title: message.command as string,
					kind: "execute",
					status: "completed",
					content: [textContent(fenced(message.output as string, "console"))],
				});
				return;
		}
	}

	/** Ends what an earlier session shows, whose calls without a result will get none. */
	replayed(): void {
		this.#leaveCalls();
	}
}
