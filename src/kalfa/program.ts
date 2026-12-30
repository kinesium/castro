// kalfa, the workflow that Castro's agents work by (ADR-0031): where it is on this machine, and how Castro runs it. It
// is a program of its own, which other harnesses on the machine use too, so Castro asks it and never reads its files.
import { spawn } from "node:child_process";
import { accessSync, constants, existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join } from "node:path";

/** Names another kalfa than the one of this machine, as tests do: a program, or a kalfa.mjs. */
export const KALFA_VARIABLE = "CASTRO_KALFA";

/** What starts kalfa: a program and what goes before kalfa's own arguments. */
export interface KalfaProgram {
	file: string;
	args: string[];
	/** The file that is kalfa, for the doctor. */
	path: string;
}

/** Where kalfa's own installer puts the release in use, and Castro too. */
export function kalfaAppDir(env: NodeJS.ProcessEnv = process.env, home: string = env.HOME || homedir()): string {
	return join(env.XDG_DATA_HOME || join(home, ".local", "share"), "kalfa", "app");
}

/** A built kalfa runs on Castro's own Node, which starts it faster than its shell script does, and is always there. */
function programAt(path: string): KalfaProgram {
	const real = realpathSync(path);
	const bundle = basename(real) === "kalfa.mjs" ? real : join(dirname(real), "kalfa.mjs");
	return existsSync(bundle)
		? { file: process.execPath, args: [bundle], path: bundle }
		: { file: path, args: [], path: real };
}

function onPath(env: NodeJS.ProcessEnv): string | undefined {
	return (env.PATH ?? "")
		.split(delimiter)
		.filter(Boolean)
		.map((dir) => join(dir, "kalfa"))
		.find((path) => {
			try {
				accessSync(path, constants.X_OK);
				return true;
			} catch {
				return false;
			}
		});
}

/** The kalfa of this machine: the one a variable names, the one on the PATH, or a release; none where there is none. */
export function findKalfa(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): KalfaProgram | undefined {
	const named = env[KALFA_VARIABLE];
	const release = join(kalfaAppDir(env, home), "current", "dist", "kalfa.mjs");
	const path = named ?? onPath(env) ?? (existsSync(release) ? release : undefined);
	return path && existsSync(path) ? programAt(path) : undefined;
}

/** What has the commands of an agent run the same kalfa: on Castro's own Node, and on the PATH where another or none is. */
export function commandVariables(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
	const program = findKalfa(env);
	if (!program) return {};
	const found = onPath(env);
	const isFound = found !== undefined && programAt(found).path === program.path;
	return {
		KALFA_NODE: process.execPath,
		...(!isFound && { PATH: [dirname(program.path), env.PATH].filter(Boolean).join(delimiter) }),
	};
}

/** kalfa refused, or is not there; the message says why, for you. */
export class KalfaError extends Error {
	/** Its exit code: 2 for a wrong call. */
	readonly code: number | undefined;
	constructor(message: string, code?: number) {
		super(message);
		this.code = code;
	}
}

export interface KalfaRun {
	cwd: string;
	input?: string;
	/** The session it is asked for, by which kalfa knows its task; left out when you ask it yourself. */
	session?: string;
	/** After this long without an answer it is stopped. */
	timeoutMs?: number;
	env?: NodeJS.ProcessEnv;
}

const TIMEOUT_MS = 30_000;

/** The variables that say to kalfa which harness and session runs it. */
export function sessionVariables(session: string | undefined): NodeJS.ProcessEnv {
	return session ? { KALFA_HARNESS: "castro", KALFA_HARNESS_SESSION: session } : {};
}

/** Without what a castro started from another session's shell inherits, which would say it is that session. */
function withoutSession(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const { KALFA_HARNESS: _harness, KALFA_HARNESS_SESSION: _session, CLAUDECODE: _claude, ...rest } = env;
	return rest;
}

/** What kalfa printed, and its exit code. */
export interface KalfaAnswer {
	out: string;
	err: string;
	code: number;
}

/** Runs kalfa and waits for it; it rejects only where kalfa cannot run or does not answer. */
export function startKalfa(args: readonly string[], run: KalfaRun): Promise<KalfaAnswer> {
	const env = run.env ?? process.env;
	const program = findKalfa(env);
	if (!program) return Promise.reject(new KalfaError("kalfa is not on this machine; /kalfa installs it"));
	return new Promise((resolve, reject) => {
		const child = spawn(program.file, [...program.args, ...args], {
			cwd: run.cwd,
			env: { ...withoutSession(env), ...sessionVariables(run.session) },
			stdio: ["pipe", "pipe", "pipe"],
			timeout: run.timeoutMs ?? TIMEOUT_MS,
		});
		let out = "";
		let err = "";
		child.stdout.setEncoding("utf8").on("data", (text: string) => {
			out += text;
		});
		child.stderr.setEncoding("utf8").on("data", (text: string) => {
			err += text;
		});
		child.on("error", (error) => reject(new KalfaError(`kalfa could not start: ${error.message}`)));
		child.on("close", (code) => {
			if (code === null) reject(new KalfaError(`kalfa ${args.slice(0, 3).join(" ")} did not answer in time`));
			else resolve({ out, err, code });
		});
		child.stdin.on("error", () => {});
		child.stdin.end(run.input ?? "");
	});
}

/** The first line of what kalfa says went wrong, without the name of its command. */
function reasonOf({ out, err }: KalfaAnswer): string {
	const line = (err.trim() || out.trim()).split("\n")[0] ?? "";
	return line.replace(/^kalfa[a-z -]*: /, "") || "kalfa failed and did not say why";
}

/** Runs a command of kalfa and gives what it printed; throws its reason. */
export async function kalfa(args: readonly string[], run: KalfaRun): Promise<string> {
	const answer = await startKalfa(args, run);
	if (answer.code !== 0) throw new KalfaError(reasonOf(answer), answer.code);
	return answer.out.trimEnd();
}

/** The JSON document of a command of kalfa. */
export async function kalfaJson<T>(args: readonly string[], run: KalfaRun): Promise<T> {
	const text = await kalfa([...args, "--json"], run);
	try {
		return JSON.parse(text) as T;
	} catch {
		throw new KalfaError(`kalfa ${args.slice(0, 3).join(" ")} printed no JSON`);
	}
}
