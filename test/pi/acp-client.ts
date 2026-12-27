import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import {
	type ClientCapabilities,
	type ClientConnection,
	type ClientContext,
	type CreateElicitationRequest,
	client,
	type ElicitationContentValue,
	methods,
	ndJsonStream,
	PROTOCOL_VERSION,
	type RequestPermissionRequest,
	type SessionUpdate,
} from "@agentclientprotocol/sdk";
import type { CastroSandbox } from "../support/sandbox.ts";

/** What Zed says it can do, as far as Castro asks. */
export const ZED: ClientCapabilities = {
	auth: { terminal: true },
	elicitation: { form: {} },
	session: { notices: {}, compaction: {} },
	_meta: { terminal_output: true },
};

const WAIT_MS = 30_000;

/** An ACP client that starts castro acp in a sandbox and keeps all it is shown and asked. */
export class TestClient {
	readonly updates: SessionUpdate[] = [];
	readonly forms: CreateElicitationRequest[] = [];
	readonly permissions: RequestPermissionRequest[] = [];
	/** What it answers forms and permission prompts with, in turn. */
	readonly formAnswers: Record<string, ElicitationContentValue>[] = [];
	readonly permissionAnswers: string[] = [];
	/** Leaves forms open, as you do while you think. */
	holdForms = false;
	agent!: ClientContext;
	#connection!: ClientConnection;
	#child!: ChildProcess;
	#heard = new Set<() => void>();

	static async start(
		sandbox: CastroSandbox,
		{ args, env }: { args: string[]; env: Record<string, string> },
		clientCapabilities: ClientCapabilities = ZED,
	): Promise<TestClient> {
		const test = new TestClient();
		test.#child = spawn(process.execPath, [join(sandbox.castroPackage, "bin", "castro.js"), "acp", ...args], {
			cwd: sandbox.root,
			env: { ...sandbox.env, ...env },
			stdio: ["pipe", "pipe", "inherit"],
		});
		const app = client({ name: "castro-test" })
			.onNotification(methods.client.session.update, ({ params }) => {
				test.updates.push(params.update);
				for (const heard of test.#heard) heard();
			})
			.onRequest(methods.client.elicitation.create, ({ params }) => {
				test.forms.push(params);
				if (test.holdForms) {
					for (const heard of test.#heard) heard();
					return new Promise(() => {});
				}
				const content = test.formAnswers.shift();
				return content ? { action: "accept", content } : { action: "cancel" };
			})
			.onRequest(methods.client.session.requestPermission, ({ params }) => {
				test.permissions.push(params);
				const optionId = test.permissionAnswers.shift();
				return { outcome: optionId ? { outcome: "selected", optionId } : { outcome: "cancelled" } };
			});
		test.#connection = app.connect(
			ndJsonStream(
				Writable.toWeb(test.#child.stdin as Writable) as WritableStream<Uint8Array>,
				Readable.toWeb(test.#child.stdout as Readable) as ReadableStream<Uint8Array>,
			),
		);
		test.agent = test.#connection.agent;
		await test.agent.request(methods.agent.initialize, {
			protocolVersion: PROTOCOL_VERSION,
			clientInfo: { name: "test", title: "Test editor", version: "1" },
			clientCapabilities,
		});
		return test;
	}

	async prompt(sessionId: string, text: string): Promise<string> {
		const { stopReason } = await this.agent.request(methods.agent.session.prompt, {
			sessionId,
			prompt: [{ type: "text", text }],
		});
		return stopReason;
	}

	/** Waits until what it was shown reads as wanted. */
	async until(what: string, seen: (conversation: string[]) => boolean): Promise<void> {
		const started = Date.now();
		while (!seen(this.conversation())) {
			const left = WAIT_MS - (Date.now() - started);
			if (left <= 0) throw new Error(`No ${what} in\n${this.conversation().join("\n")}`);
			await new Promise<void>((resolve) => {
				const heard = () => {
					clearTimeout(timer);
					this.#heard.delete(heard);
					resolve();
				};
				const timer = setTimeout(heard, left);
				this.#heard.add(heard);
			});
		}
	}

	/** The conversation as the client shows it, a line for each message, call and renewal, in the order they came. */
	conversation(): string[] {
		const lines: { key: string; text: string }[] = [];
		const line = (key: string, text: string, add = false) => {
			const known = lines.find((each) => each.key === key);
			if (!known) lines.push({ key, text });
			else known.text = add ? known.text + text : text;
		};
		const calls = new Map<string, { title?: string | null; status?: string | null; output: string }>();
		for (const update of this.updates) {
			switch (update.sessionUpdate) {
				case "user_message_chunk":
				case "agent_message_chunk":
				case "agent_thought_chunk": {
					const who = { user_message_chunk: "you", agent_message_chunk: "agent", agent_thought_chunk: "thinks" };
					const said = update.content.type === "text" ? update.content.text : `[${update.content.type}]`;
					const key = `${update.sessionUpdate} ${update.messageId}`;
					const first = !lines.some((each) => each.key === key);
					line(key, first ? `${who[update.sessionUpdate]}: ${said}` : said, true);
					break;
				}
				case "tool_call":
				case "tool_call_update": {
					const call = calls.get(update.toolCallId) ?? { output: "" };
					calls.set(update.toolCallId, call);
					call.title = update.title ?? call.title;
					call.status = update.status ?? call.status;
					const meta = update._meta as { terminal_output?: { data: string }; terminal_exit?: { exit_code: number } };
					call.output += meta?.terminal_output?.data ?? "";
					if (meta?.terminal_exit) call.output += `(${meta.terminal_exit.exit_code})`;
					line(update.toolCallId, `${call.title} ${call.status}${call.output ? `: ${call.output}` : ""}`);
					break;
				}
				case "compaction_update":
					line(update.compactionId, `renewal ${update.status}`);
					break;
			}
		}
		return lines.map(({ text }) => text.trim());
	}

	async stop(): Promise<void> {
		const gone = new Promise<void>((resolve) => this.#child.once("close", () => resolve()));
		this.#child.stdin?.end();
		await gone;
	}
}
