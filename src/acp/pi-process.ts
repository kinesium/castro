// The castro castro acp runs for one session, in pi's RPC mode: its commands and their answers, and its events, each a
// line of JSON. pi stops as its input ends, stopping what it runs.
import { type ChildProcess, spawn } from "node:child_process";
import { join } from "node:path";
import type {
	JsonAgentSessionEvent,
	RpcCommand,
	RpcExtensionUIRequest,
	RpcExtensionUIResponse,
	RpcResponse,
} from "@earendil-works/pi-coding-agent";
import { log } from "../log.ts";
import { thisPackageDir } from "../setup/castro-package.ts";
import { ACP_VARIABLE } from "./messages.ts";

/** How long a session has to stop once its input ended, with its background commands and MCP servers. */
const STOP_MS = 10_000;

/** What Casterm sets in a pane, which an editor started from there passes on, though its agents are in no pane. */
const CASTERM_VARIABLES = ["CASTERM_PANE", "CASTERM_SOCKET"];

/** Something the session's process says without being asked. */
export type PiMessage = JsonAgentSessionEvent | RpcExtensionUIRequest | { type: "extension_error"; error: string };

type CommandOf<Type extends RpcCommand["type"]> = Extract<RpcCommand, { type: Type }>;
type DataOf<Type extends RpcCommand["type"]> =
	Extract<RpcResponse, { command: Type; success: true }> extends { data: infer Data } ? Data : undefined;

export interface PiProcessOptions {
	/** The name of the client the session is of. */
	client: string;
	cwd: string;
	args: readonly string[];
	onMessage(message: PiMessage): void;
	/** Called once, when the process is gone, with why, unless it was stopped. */
	onGone(why: string | undefined): void;
}

/** Node's exit code when it has nothing left to do while its program still waits, as on an answer nobody can give. */
const WAITS_FOREVER = 13;

/** Why a castro that was not stopped is gone. */
function whyGone(code: number | null, signal: NodeJS.Signals | null): string {
	if (code === WAITS_FOREVER) {
		return "Castro stopped: an extension asks something as the session starts, which works only in a terminal";
	}
	return `Castro stopped, ${signal ?? `with code ${code}`}`;
}

/** Splits what a stream says into its lines, at line feeds alone, as JSON's strings may hold other line ends. */
export function lineReader(onLine: (line: string) => void): (chunk: string) => void {
	let rest = "";
	return (chunk) => {
		const lines = (rest + chunk).split("\n");
		rest = lines.pop() ?? "";
		for (const line of lines) if (line) onLine(line);
	};
}

export class PiProcess {
	readonly #child: ChildProcess;
	readonly #waiting = new Map<string, { resolve: (response: RpcResponse) => void; reject: (error: Error) => void }>();
	readonly #exited: Promise<void>;
	#next = 0;
	#stopping = false;
	#gone = false;

	constructor({ client, cwd, args, onMessage, onGone }: PiProcessOptions) {
		const env: NodeJS.ProcessEnv = { ...process.env, [ACP_VARIABLE]: client };
		for (const name of CASTERM_VARIABLES) delete env[name];
		this.#child = spawn(
			process.execPath,
			[join(thisPackageDir(), "bin", "castro.js"), "--mode", "rpc", ...args],
			// What it says of trouble goes where the client keeps castro acp's own.
			{ cwd, env, stdio: ["pipe", "pipe", "inherit"] },
		);
		this.#child.stdin?.on("error", (error) => log("acp", `a session took no input: ${error.message}`));
		this.#child.stdout?.setEncoding("utf8").on(
			"data",
			lineReader((line) => this.#read(line, onMessage)),
		);
		this.#exited = new Promise((resolve) => {
			const gone = (why: string) => {
				if (this.#gone) return;
				this.#gone = true;
				for (const { reject } of this.#waiting.values()) reject(new Error(why));
				this.#waiting.clear();
				onGone(this.#stopping ? undefined : why);
				resolve();
			};
			this.#child.on("error", (error) => gone(`Castro did not start: ${error.message}`));
			this.#child.on("close", (code, signal) => gone(whyGone(code, signal)));
		});
	}

	#read(line: string, onMessage: (message: PiMessage) => void): void {
		let message: PiMessage | RpcResponse;
		try {
			message = JSON.parse(line) as PiMessage | RpcResponse;
		} catch {
			log("acp", `a session wrote what is no message: ${line.slice(0, 200)}`);
			return;
		}
		if (message.type !== "response") {
			onMessage(message);
			return;
		}
		const waiting = message.id === undefined ? undefined : this.#waiting.get(message.id);
		if (message.id === undefined || !waiting) return;
		this.#waiting.delete(message.id);
		if (message.success) waiting.resolve(message);
		else waiting.reject(new Error(message.error));
	}

	#write(message: RpcCommand | RpcExtensionUIResponse): void {
		this.#child.stdin?.write(`${JSON.stringify(message)}\n`);
	}

	/**
	 * Gives pi a command, resolving with what it answers, or failing with why it did not take it. `taken` is called with
	 * the answer as it is read, before anything pi says after it.
	 */
	command<Type extends RpcCommand["type"]>(
		command: CommandOf<Type>,
		taken?: (data: DataOf<Type>) => void,
	): Promise<DataOf<Type>> {
		if (this.#gone) return Promise.reject(new Error("The session's Castro has stopped"));
		const id = `acp-${this.#next++}`;
		return new Promise((resolve, reject) => {
			this.#waiting.set(id, {
				resolve: (response) => {
					const data = (response as { data?: unknown }).data as DataOf<Type>;
					taken?.(data);
					resolve(data);
				},
				reject,
			});
			this.#write({ ...command, id });
		});
	}

	/** Answers a dialog of an extension's. */
	answer(response: RpcExtensionUIResponse): void {
		if (!this.#gone) this.#write(response);
	}

	/** Has the session quit, as pi does when its input ends, and stops it if it does not. */
	async stop(): Promise<void> {
		this.#stopping = true;
		this.#child.stdin?.end();
		const timer = setTimeout(() => this.#child.kill("SIGKILL"), STOP_MS);
		await this.#exited;
		clearTimeout(timer);
	}
}
