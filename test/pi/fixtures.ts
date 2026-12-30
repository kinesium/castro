import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test as base, inject } from "vitest";
import { CastroSandbox } from "../support/sandbox.ts";

/** Gives a fixture its sandbox, and fails what used it when Castro's look could not draw something there. */
export async function useSandbox(use: (sandbox: CastroSandbox) => Promise<void>, kalfa?: string): Promise<void> {
	const sandbox = new CastroSandbox(inject("castroPackage"), kalfa);
	try {
		await use(sandbox);
		// What the look cannot draw shows as pi draws it, so only the log tells.
		const log = join(sandbox.home, ".castro", "logs", "castro.log");
		const undrawn = existsSync(log)
			? /look: could not draw[\s\S]*?(?=\n\d{4}-|$)/.exec(readFileSync(log, "utf8"))
			: null;
		if (undrawn) throw new Error(undrawn[0]);
	} finally {
		await sandbox.dispose();
	}
}

export const test = base.extend<{ sandbox: CastroSandbox }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: ({}, use) => useSandbox(use),
});

/** Runs kalfa in the sandbox's working folder, as you would, and gives what it printed. */
export type SandboxKalfa = (...args: string[]) => string;

/** The same with something on its standard input. */
export function kalfaReads(sandbox: CastroSandbox, input: string, ...args: string[]): string {
	return execFileSync(process.execPath, [inject("kalfa"), ...args], {
		cwd: sandbox.cwd,
		env: sandbox.env,
		encoding: "utf8",
		input,
	});
}

/** A sandbox whose machine has kalfa, which you chose to use, and a hand on it beside the agent's. */
export const kalfaTest = base.extend<{ sandbox: CastroSandbox; kalfa: SandboxKalfa }>({
	// biome-ignore lint/correctness/noEmptyPattern: vitest reads a fixture's dependencies from its destructured context
	sandbox: ({}, use) => useSandbox(use, inject("kalfa")),
	kalfa: ({ sandbox }, use) => use((...args) => kalfaReads(sandbox, "", ...args)),
});
