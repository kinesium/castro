// vitest global setup: kalfa as its repository has it at a pinned commit, built once and kept in .build/kalfa, so the
// tests show that Castro and the program itself understand each other. CASTRO_TEST_KALFA names a kalfa.mjs of your own
// instead, as one with a change that both need.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { TestProject } from "vitest/node";
import { workDir } from "../../build/paths.ts";
import { withoutRepositoryVariables } from "../../src/workspace.ts";

declare module "vitest" {
	export interface ProvidedContext {
		/** The built kalfa.mjs. */
		kalfa: string;
	}
}

const REPOSITORY = "https://github.com/kinesium/kalfa.git";
const COMMIT = "713bdccd6e9e0ab6b70fa773741de75ff08b658d";

/** The kalfa.mjs of the pinned commit, which it builds first where it is not there yet. */
export function kalfaProgram(): string {
	const named = process.env.CASTRO_TEST_KALFA;
	if (named) return named;
	const target = join(workDir, "kalfa", COMMIT);
	const program = join(target, "dist", "kalfa.mjs");
	if (existsSync(program)) return program;
	mkdirSync(join(workDir, "kalfa"), { recursive: true });
	const staging = mkdtempSync(join(workDir, "kalfa", ".building-"));
	const run = (command: string, ...args: string[]) =>
		execFileSync(command, args, { cwd: staging, env: withoutRepositoryVariables(process.env), stdio: "pipe" });
	try {
		console.log(`Building kalfa ${COMMIT.slice(0, 7)} for the tests.`);
		run("git", "init", "-q");
		run("git", "fetch", "-q", "--depth", "1", REPOSITORY, COMMIT);
		run("git", "checkout", "-q", "FETCH_HEAD");
		run("npm", "ci", "--no-audit", "--no-fund");
		run("npm", "run", "build");
		renameSync(staging, target);
	} finally {
		rmSync(staging, { recursive: true, force: true });
	}
	return program;
}

export default function setup(project: TestProject): void {
	project.provide("kalfa", kalfaProgram());
}
