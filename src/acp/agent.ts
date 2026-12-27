// castro acp: Castro for Zed, JetBrains' IDEs and other clients of the Agent Client Protocol (ADR-0031). It speaks the
// protocol's version 1 on its input and output, and runs a castro of its own for each session, in the session's folder,
// so a session has all to itself what one in a terminal has. It loads nothing of pi's itself.
import { statSync } from "node:fs";
import { isAbsolute } from "node:path";
import { Readable, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import {
	type AgentContext,
	agent,
	type JsonRpcId,
	type McpServer,
	methods,
	ndJsonStream,
	PROTOCOL_VERSION,
	RequestError,
} from "@agentclientprotocol/sdk";
import { thisBuild } from "../cli/version.ts";
import { log } from "../log.ts";
import { type OpenSessionRecord, openSessions } from "../sessions/open-sessions.ts";
import { PROCESS_TITLE, recordRunningVersion } from "../setup/running.ts";
import { type ClientFeatures, clientFeatures } from "./client-features.ts";
import type { ClientMcpServer } from "./messages.ts";
import { AcpSession, type EarlierSession } from "./session.ts";
import { type Chain, chainWith, readChains, sessionPage } from "./sessions.ts";

const LOGIN = "--login";
/** How long an earlier castro of the client's has to leave a session, as when the client starts its agent again. */
const LEAVE_MS = 8000;
const LEAVE_POLL_MS = 100;

/** The client's MCP servers as pi has them, whose names take only letters, digits, _ and -. */
export function mcpServers(servers: readonly McpServer[]): Record<string, ClientMcpServer> {
	const named: Record<string, ClientMcpServer> = {};
	const valuesOf = (pairs: readonly { name: string; value: string }[]) =>
		Object.fromEntries(pairs.map(({ name, value }) => [name, value]));
	for (const server of servers) {
		const plain = server.name.replace(/[^A-Za-z0-9_-]+/g, "-") || "server";
		let name = plain;
		for (let next = 2; name in named; next++) name = `${plain}-${next}`;
		if ("command" in server) {
			named[name] = { command: server.command, args: server.args, env: valuesOf(server.env) };
		} else if (server.type === "http") named[name] = { url: server.url, headers: valuesOf(server.headers) };
		else throw RequestError.invalidParams({ server: server.name }, "Castro has no SSE transport for MCP servers");
	}
	return named;
}

/** The open session that has one of a chain's sessions, if any does. */
function openIn(chain: Chain): OpenSessionRecord | undefined {
	return openSessions().find((record) => chain.some((session) => session.id === record.session.id));
}

/** Fails when another agent has the session open, as two would write over each other's work in its file. */
async function refuseOpen(chain: Chain): Promise<void> {
	let open = openIn(chain);
	for (let waited = 0; open?.client && waited < LEAVE_MS; waited += LEAVE_POLL_MS) {
		await sleep(LEAVE_POLL_MS);
		open = openIn(chain);
	}
	if (!open) return;
	const where = open.casterm ? `Casterm's pane ${open.casterm.pane}` : (open.client ?? "a terminal");
	throw new RequestError(-32603, `This session is open in ${where}, as pid ${open.pid}; close it there first`);
}

function requireFolder(cwd: string): void {
	if (!isAbsolute(cwd)) throw RequestError.invalidParams({ cwd }, "The session's folder must be an absolute path");
	if (!statSync(cwd, { throwIfNoEntry: false })?.isDirectory()) {
		throw RequestError.invalidParams({ cwd }, `The session's folder is not there: ${cwd}`);
	}
}

/** The request a client asks for a session with. */
interface Asked {
	client: AgentContext;
	requestId: JsonRpcId;
}

/** Asks whether to trust a project, before the session it is asked for is there; undefined when left open. */
async function askTrust({ client, requestId }: Asked, cwd: string): Promise<boolean | undefined> {
	const response = await client.request(methods.client.elicitation.create, {
		mode: "form",
		requestId,
		message: `${cwd} has settings, skills or extensions of its own for the agent. Extensions run code as you.`,
		requestedSchema: {
			type: "object",
			properties: {
				trust: {
					type: "string",
					title: "Do you trust this project?",
					oneOf: [
						{ const: "yes", title: "Trust it", description: "The agent loads them, from now on" },
						{ const: "no", title: "Leave them out", description: "The agent goes without them, from now on" },
					],
				},
			},
			required: ["trust"],
		},
	});
	const { trust } = (response as { content?: { trust?: unknown } | null }).content ?? {};
	return response.action === "accept" && (trust === "yes" || trust === "no") ? trust === "yes" : undefined;
}

/** Speaks ACP on the standard streams until the client ends them, starting each session's castro with the arguments. */
async function serve(args: readonly string[]): Promise<void> {
	const sessions = new Map<string, AcpSession>();
	/** The sessions whose castro stopped by itself, which the client may open again. */
	const stopped = new Set<string>();
	let features: ClientFeatures = clientFeatures({});

	const sessionOf = (id: string): AcpSession => {
		const session = sessions.get(id);
		if (session) return session;
		if (stopped.has(id)) throw new RequestError(-32603, "Castro stopped in this session; open it again to go on");
		throw RequestError.sessionNotFound(id);
	};
	const start = async (
		{ client, requestId }: Asked,
		{ cwd, mcpServers: servers }: { cwd: string; mcpServers: McpServer[] },
		earlier?: EarlierSession,
	): Promise<AcpSession> => {
		requireFolder(cwd);
		const open = () =>
			AcpSession.open({
				client,
				features,
				cwd,
				args,
				servers: mcpServers(servers),
				earlier,
				onGone: (session, why) => {
					if (sessions.get(session.id) !== session) return;
					sessions.delete(session.id);
					if (why) stopped.add(session.id);
				},
			});
		try {
			let session = await open();
			if (session.untrusted && features.forms) {
				const trust = await askTrust({ client, requestId }, cwd).catch(() => undefined);
				if (trust !== undefined) await session.trust(trust);
				if (trust) {
					await session.close();
					session = await open();
				}
			}
			sessions.set(session.id, session);
			stopped.delete(session.id);
			return session;
		} catch (error) {
			if (error instanceof RequestError) throw error;
			throw new RequestError(-32603, (error as Error).message);
		}
	};
	/** Opens an earlier session at its latest, once whatever had it open has left it. */
	const reopen = async (asked: Asked, params: { sessionId: string; cwd: string; mcpServers?: McpServer[] }) => {
		const { sessionId: id, cwd } = params;
		const here = sessions.get(id);
		await here?.close();
		const chain = chainWith(await readChains(), id);
		// pi keeps a session once it has an answer, so one opened here without any has nothing to go back to.
		if (!chain && !here) throw RequestError.sessionNotFound(id);
		if (chain) await refuseOpen(chain);
		return { chain, session: await start(asked, { cwd, mcpServers: params.mcpServers ?? [] }, { id, chain }) };
	};
	/** Has a session show itself once the answer that names it is on its way. */
	const beginSoon = (session: AcpSession) => setImmediate(() => session.begin());

	const app = agent({ name: "castro" })
		.onRequest(methods.agent.initialize, ({ params }) => {
			features = clientFeatures(params);
			log("acp", `${features.name} ${params.clientInfo?.version ?? ""} connected`);
			return {
				protocolVersion: PROTOCOL_VERSION,
				agentInfo: { name: "castro", title: "Castro", version: thisBuild() },
				agentCapabilities: {
					loadSession: true,
					promptCapabilities: { image: true, embeddedContext: true },
					mcpCapabilities: { http: true },
					sessionCapabilities: { list: {}, resume: {}, close: {} },
				},
				authMethods: features.terminalLogin
					? [
							{
								type: "terminal" as const,
								id: "castro-login",
								name: "Log in to a model provider",
								description: "A Claude, ChatGPT or Copilot subscription, or a provider's API key",
								args: [LOGIN],
							},
						]
					: [],
			};
		})
		.onRequest(methods.agent.session.new, async (asked) => {
			const session = await start(asked, asked.params);
			beginSoon(session);
			return { sessionId: session.id, ...session.setup };
		})
		.onRequest(methods.agent.session.load, async (asked) => {
			const { session, chain } = await reopen(asked, asked.params);
			session.replay(chain ?? []);
			return session.setup;
		})
		.onRequest(methods.agent.session.resume, async (asked) => {
			const { session } = await reopen(asked, asked.params);
			beginSoon(session);
			return session.setup;
		})
		.onRequest(methods.agent.session.list, async ({ params }) => {
			try {
				return sessionPage(await readChains(), params);
			} catch (error) {
				throw RequestError.invalidParams(undefined, (error as Error).message);
			}
		})
		.onRequest(methods.agent.session.close, async ({ params }) => {
			await sessions.get(params.sessionId)?.close();
			return {};
		})
		.onRequest(methods.agent.session.prompt, ({ params }) => sessionOf(params.sessionId).prompt(params.prompt))
		.onNotification(methods.agent.session.cancel, async ({ params }) => {
			await sessions
				.get(params.sessionId)
				?.cancel()
				.catch((error: Error) => log("acp", `could not cancel: ${error.message}`));
		})
		.onRequest(methods.agent.session.setConfigOption, async ({ params }) => {
			const configOptions = await sessionOf(params.sessionId).choose(params.configId, params.value);
			if (!configOptions) {
				throw RequestError.invalidParams(undefined, `${params.configId} has no value ${params.value} here`);
			}
			return { configOptions };
		})
		.onRequest(methods.agent.session.setMode, async ({ params }) => {
			if (!(await sessionOf(params.sessionId).choose("mode", params.modeId))) {
				throw RequestError.invalidParams(undefined, `There is no mode ${params.modeId}`);
			}
			return {};
		});

	const connection = app.connect(
		ndJsonStream(
			Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
			Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
		),
	);
	const signalled = new Promise<void>((resolve) => {
		for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, () => resolve());
	});
	await Promise.race([connection.closed, signalled]);
	await Promise.all([...sessions.values()].map((session) => session.close()));
}

const HELP = `Usage: castro acp [options]

Serves an ACP client, such as Zed or a JetBrains IDE, over standard input and output.
The client starts it: add an agent there with the command castro and the argument acp.
Options are those castro takes, such as --model, and go to each session.

  --login   Log in to a model provider and exit, which clients run in a terminal
`;

/** Runs castro acp; resolves with the arguments to run pi with instead, as to log in. */
export async function runAcp(args: readonly string[]): Promise<string[] | undefined> {
	if (args.includes("--help") || args.includes("-h")) {
		process.stdout.write(HELP);
		return undefined;
	}
	if (args.includes(LOGIN)) return (await import("./login.ts")).loginArgs();
	process.title = PROCESS_TITLE;
	recordRunningVersion();
	await serve(args);
	process.exit(0);
}
