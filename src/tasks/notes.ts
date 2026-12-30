// Notes as kalfa keeps them (CONTEXT.md, "Note"; ADR-0031): work you thought of and that is no task yet, a project's or
// one for every project. You add one with /note or castro note, take one up for the agent to start on, and an agent
// adds one when you ask it to. A note and the task that came of it are one piece of work: kalfa ends the note with it.
import { type KalfaRun, kalfa, kalfaJson } from "../kalfa/program.ts";
import type { Task } from "./tasks.ts";

export interface Note {
	id: string;
	title: string;
	/** Your own words, or what an agent wrote. */
	text: string;
	status: "open" | "done";
	/** Whether it is for every project. */
	general: boolean;
	added: number;
	/** What brings it back, for one that waits. */
	when?: string;
	/** What came of it. */
	result?: string;
	/** The task that came of it, with kalfa's name for the project of that where the note is for every one. */
	task?: { id: string; key?: string };
}

/** A note in kalfa's JSON, as much of it as Castro shows. */
interface KalfaNote {
	id: string;
	layer: "project" | "personal" | "agent" | "machine";
	state: "inbox" | "deferred" | "ready" | "done" | "dropped";
	words: { text: string }[];
	title?: string;
	body?: string;
	condition?: string;
	task?: { id: string; key?: string };
	made: { at: string };
	closed?: { result?: string };
}

/** The longest title taken from your words. */
const MAX_TITLE = 80;

/** Your words as a title and, where they are more than that, the whole of them. */
export function splitNote(typed: string): { title: string; words?: string } {
	const text = typed.trim();
	const first = text.split("\n")[0]?.trim() ?? "";
	if (first.length <= MAX_TITLE) return first === text ? { title: text } : { title: first, words: text };
	return { title: `${first.slice(0, MAX_TITLE - 1).trimEnd()}…`, words: text };
}

function noteOf(note: KalfaNote): Note {
	const words = note.words.map(({ text }) => text).join("\n\n");
	const text = [words, note.body].filter(Boolean).join("\n\n");
	return {
		id: note.id,
		title: note.title ?? splitNote(text).title,
		text,
		status: note.state === "done" || note.state === "dropped" ? "done" : "open",
		general: note.layer !== "project" && note.layer !== "agent",
		added: Date.parse(note.made.at),
		...(note.condition && { when: note.condition }),
		...(note.closed?.result && { result: note.closed.result }),
		...(note.task && { task: note.task }),
	};
}

/**
 * The notes without those whose task is in work, which are that task. One that is still open after its task has ended,
 * as while a worker's result waits for your yes, says so.
 */
export function withoutBegun(notes: readonly Note[], taskOf: (note: Note) => Task | undefined): Note[] {
	return notes.flatMap((note) => {
		const task = note.status === "open" ? taskOf(note) : undefined;
		if (!task) return [note];
		return task.status === "open" ? [] : [{ ...note, when: `its task ${task.id} has ended` }];
	});
}

/** The notes that a session in a folder sees, its project's and the general ones, whatever came of them. */
export async function loadNotes(run: KalfaRun): Promise<Note[]> {
	const { notes } = await kalfaJson<{ notes: KalfaNote[] }>(["planner", "note", "list", "--all"], run);
	return notes.map(noteOf).sort((a, b) => b.added - a.added);
}

/** Adds a note of yours, to the folder's project or for every project. */
export async function addNote(typed: string, general: boolean, run: KalfaRun): Promise<Note> {
	const { title, words } = splitNote(typed);
	const layer = general ? ["--layer", "personal"] : [];
	const document = await kalfaJson<{ note: KalfaNote }>(
		["planner", "note", "add", "--operator", "--title", title, ...(words ? ["--words", words] : []), ...layer],
		run,
	);
	return noteOf(document.note);
}

export async function finishNote(note: Note, result: string, run: KalfaRun): Promise<void> {
	await kalfa(["planner", "note", "change", note.id, "--operator", "--state", "done", "--result", result], run);
}

/** Ties a note to the task that came of it, where the agent did not start that from the note, so the two are one. */
export async function becameTask(note: Note, task: Task, run: KalfaRun): Promise<void> {
	const project = note.general ? ["--task-project", task.key] : [];
	await kalfa(["planner", "note", "change", note.id, "--operator", "--task", task.id, ...project], run);
}

/** Opens a note again as work that no task has. */
export async function reopenNote(note: Note, run: KalfaRun): Promise<void> {
	await kalfa(["planner", "note", "change", note.id, "--operator", "--state", "inbox", "--task", ""], run);
}
