// castro note [--general] [<text>]: keeps a note for the project of the folder it runs in, or with --general for every
// project, without going through a model. kalfa has the notes (ADR-0031). Without text you write it in your $EDITOR.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { usesKalfa } from "../kalfa/choice.ts";
import { log } from "../log.ts";
import { addNote } from "../tasks/notes.ts";

const USAGE = `Usage: castro note [--general] [<text>]
Keeps a note for the project of the folder you are in, or with --general for every project.
Without text you write it in your $EDITOR, for a longer one: its first line is its title.`;

export async function runNote(args: string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(USAGE);
		return;
	}
	const general = args.includes("--general");
	const words = args.filter((arg) => arg !== "--general");
	const unknown = words.find((word) => word.startsWith("--") && word !== "--");
	if (unknown) {
		console.error(`castro note: unknown option ${unknown}\n${USAGE}`);
		process.exitCode = 2;
		return;
	}
	if (!usesKalfa()) {
		console.error("castro note: kalfa keeps the notes, and it is off; /kalfa in an agent turns it on");
		process.exitCode = 1;
		return;
	}
	const typed = words.filter((word) => word !== "--").join(" ");
	try {
		const text = (typed.trim() ? typed : writeInEditor()).trim();
		if (!text) {
			console.log("The note was left empty, so it is not kept.");
			return;
		}
		const note = await addNote(text, general, { cwd: process.cwd() });
		log("tasks", `castro note added the note ${note.id}`);
		console.log(`Added the note "${note.title}"${note.general ? " for every project" : ""}.`);
	} catch (error) {
		console.error(`castro note: ${(error as Error).message}`);
		process.exitCode = 1;
	}
}

/** What you write in your $EDITOR, here in the terminal. */
function writeInEditor(): string {
	const dir = mkdtempSync(join(tmpdir(), "castro-note-"));
	const file = join(dir, "note.md");
	try {
		writeFileSync(file, "");
		const editor = process.env.VISUAL || process.env.EDITOR || "nano";
		// Through a shell, as git runs it, since it may come with arguments.
		const { status } = spawnSync("/bin/sh", ["-c", `${editor} "$1"`, "sh", file], { stdio: "inherit" });
		if (status !== 0) throw new Error(`${editor} did not run; name your editor in EDITOR, or give the note as text`);
		return readFileSync(file, "utf8");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}
