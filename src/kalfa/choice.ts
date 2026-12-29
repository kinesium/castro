// Whether Castro works by kalfa, which is yours to say (ADR-0031): asked once as you first start Castro, and changed any
// time with /kalfa. Without it Castro is a plain agent, with no tasks, rules or memory of its own.
import { homedir } from "node:os";
import { join } from "node:path";
import { writeFileAtomically } from "../atomic-write.ts";
import { readJsonObject } from "../setup/json-file.ts";
import { findKalfa } from "./program.ts";

export type KalfaChoice = "on" | "off";

function choiceFile(home: string): string {
	return join(home, ".castro", "kalfa.json");
}

/** What you chose; none before you were asked. */
export function kalfaChoice(home: string = homedir()): KalfaChoice | undefined {
	const use = readJsonObject(choiceFile(home))?.use;
	return use === "on" || use === "off" ? use : undefined;
}

function write(changes: { use?: KalfaChoice; moved?: string }, home: string): void {
	const next = { ...readJsonObject(choiceFile(home)), ...changes };
	writeFileAtomically(choiceFile(home), `${JSON.stringify(next, null, "\t")}\n`);
}

export function chooseKalfa(use: KalfaChoice, home: string = homedir()): void {
	write({ use }, home);
}

/** Whether what Castro kept itself before was moved into kalfa (src/kalfa/earlier.ts), so it is not offered again. */
export function hasMoved(home: string = homedir()): boolean {
	return typeof readJsonObject(choiceFile(home))?.moved === "string";
}

export function markMoved(home: string = homedir()): void {
	write({ moved: new Date().toISOString() }, home);
}

/** Whether sessions work by it: you chose it, and it is there. */
export function usesKalfa(home: string = homedir(), env: NodeJS.ProcessEnv = process.env): boolean {
	return kalfaChoice(home) === "on" && findKalfa(env, home) !== undefined;
}
