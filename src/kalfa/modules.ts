// kalfa's Modules, as you choose among them: kalfa says which there are and what each does, so a new one needs no
// release of Castro. They are the machine's, for every harness that uses kalfa on it.
import { homedir } from "node:os";
import { CASTROS_DUTIES } from "./contract.ts";
import { kalfa, kalfaJson } from "./program.ts";

export interface KalfaModule {
	name: string;
	/** What people call it, as Tasks and notes, and what it gives, in one line. */
	title: string;
	summary: string;
	description: string;
	isOn: boolean;
	/** What it needs before it does anything, as a private repository. */
	first?: string;
	/** The Modules that are turned on with it. */
	requires: string[];
}

interface ModuleEntry {
	name: string;
	title?: string;
	summary?: string;
	description?: string;
	on: string[];
	first?: string;
	requires?: string[];
	does?: string[];
	problem?: string;
}

/** The Modules to choose from, those that are on first: all but one that does what Castro does itself. */
export async function loadModules(home: string = homedir()): Promise<KalfaModule[]> {
	const { modules } = await kalfaJson<{ modules: ModuleEntry[] }>(["setup", "modules"], { cwd: home });
	const isCastros = ({ does = [] }: ModuleEntry) =>
		does.length > 0 && does.every((duty) => CASTROS_DUTIES.includes(duty));
	return modules
		.filter((entry) => !entry.problem && !isCastros(entry))
		.map(({ name, title = name, summary = "", description = summary, on, first, requires = [] }) => ({
			name,
			title,
			summary,
			description,
			// What a project turns on is not the machine's.
			isOn: on.some((by) => by !== "project"),
			...(first && { first }),
			requires,
		}))
		.sort((a, b) => Number(b.isOn) - Number(a.isOn));
}

/** The Modules with one turned on, and what it requires, or turned off, and what requires it. */
export function toggled(modules: readonly KalfaModule[], on: ReadonlySet<string>, name: string): Set<string> {
	const next = new Set(on);
	const turnOn = (each: string) => {
		if (next.has(each)) return;
		next.add(each);
		for (const required of modules.find((module) => module.name === each)?.requires ?? []) turnOn(required);
	};
	const turnOff = (each: string) => {
		next.delete(each);
		for (const { name: other, requires } of modules) if (next.has(other) && requires.includes(each)) turnOff(other);
	};
	if (next.has(name)) turnOff(name);
	else turnOn(name);
	return next;
}

/** Turns the Modules you chose on, and the others off, asking after each what else went along with it. */
export async function switchModules(chosen: ReadonlySet<string>, home: string = homedir()): Promise<void> {
	const switched = new Set<string>();
	for (;;) {
		const left = (await loadModules(home)).filter(({ name, isOn }) => chosen.has(name) !== isOn && !switched.has(name));
		const next = left.find(({ isOn }) => !isOn) ?? left[0];
		if (!next) return;
		await kalfa(["setup", next.isOn ? "disable" : "enable", next.name], { cwd: home });
		switched.add(next.name);
	}
}
