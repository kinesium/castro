// What Castro kept itself up to 0.10, before kalfa did (ADR-0031): tasks, ideas and lessons, as Markdown files under
// ~/.castro. Read to move them into kalfa as one document of its own (docs/contract.md there, "Import"); the files stay
// where they are, and nothing writes them any more.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { type Header, headerList, headerText, parseFrontMatter } from "../handoffs/front-matter.ts";
import { projectDirs, readProjectFile } from "../workspace.ts";
import { type KalfaRun, kalfa, kalfaJson } from "./program.ts";

interface KeptFile {
	/** Its file's name without .md, or a task's folder. */
	name: string;
	header: Header;
	title: string;
	/** The text below its title, up to its first heading, and what stands under each heading. */
	text: string;
	sections: Map<string, string>;
}

/** The sections Castro gave a task, by their headings; another one you added goes into its notes. */
const TASK_SECTIONS = ["Goal", "Plan", "Decisions", "Open questions", "Key files", "Outcome"];

function readKept(path: string, name: string): KeptFile | undefined {
	let content: string;
	try {
		content = readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
	const { header, body } = parseFrontMatter(content);
	const [first = "", ...rest] = body.trim().split("\n");
	const sections = new Map<string, string[]>();
	const text: string[] = [];
	let current = text;
	let fence: string | undefined;
	for (const line of rest) {
		const marks = /^(`{3,}|~{3,})/.exec(line.trim())?.[1];
		const heading = fence ? undefined : /^##\s+(.+?)\s*$/.exec(line)?.[1];
		if (fence ? line.trim() === fence : marks) fence = fence ? undefined : marks;
		if (heading) {
			current = [];
			sections.set(heading, current);
		} else current.push(line);
	}
	return {
		name,
		header,
		title: first.replace(/^#\s*/, "").trim(),
		text: text.join("\n").trim(),
		sections: new Map([...sections].map(([heading, lines]) => [heading, lines.join("\n").trim()])),
	};
}

function keptIn(dir: string): KeptFile[] {
	try {
		return readdirSync(dir)
			.filter((file) => file.endsWith(".md") && !file.startsWith("."))
			.sort()
			.flatMap((file) => readKept(join(dir, file), file.slice(0, -".md".length)) ?? []);
	} catch {
		return [];
	}
}

function tasksIn(project: string): KeptFile[] {
	const dir = join(project, "tasks");
	try {
		return readdirSync(dir)
			.sort()
			.flatMap((name) => readKept(join(dir, name, "task.md"), name) ?? []);
	} catch {
		return [];
	}
}

/** A time of the header as ISO 8601, or the start of Castro where a file has none that can be read. */
function timeOf(header: Header, key: string): string | undefined {
	const time = Date.parse(headerText(header, key) ?? "");
	return Number.isNaN(time) ? undefined : new Date(time).toISOString();
}
const LONG_AGO = "2026-01-01T00:00:00.000Z";

const oneLine = (text: string): string => text.replace(/\s+/g, " ").trim();

/** A plan's checklist as steps: a line below an item goes on with it, and what stands above the first is no step. */
function stepsOf(plan: string): { steps: { text: string; done: boolean }[]; above: string } {
	const steps: { text: string; done: boolean }[] = [];
	const above: string[] = [];
	for (const line of plan.split("\n")) {
		const [, mark, text] = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\]\s*(.*)$/.exec(line) ?? [];
		const last = steps.at(-1);
		if (text) steps.push({ text: oneLine(text), done: mark !== " " });
		else if (last) last.text = oneLine(`${last.text} ${line}`);
		else above.push(line);
	}
	return { steps, above: above.join("\n").trim() };
}

function taskFrom({ name, header, text, sections }: KeptFile, folder: string) {
	const { steps, above } = stepsOf(sections.get("Plan") ?? "");
	const others = [...sections].filter(([heading, body]) => body && !TASK_SECTIONS.includes(heading));
	const started = timeOf(header, "created") ?? LONG_AGO;
	const isOpen = headerText(header, "status") !== "finished";
	return {
		folder,
		id: name,
		goal: oneLine(sections.get("Goal") ?? "") || name,
		status: isOpen ? "open" : "closed",
		started,
		updated: timeOf(header, "worked") ?? started,
		...(!isOpen && { closed: timeOf(header, "finished") ?? timeOf(header, "worked") ?? started }),
		branches: headerList(header, "branches"),
		steps,
		decisions: sections.get("Decisions") ?? "",
		questions: sections.get("Open questions") ?? "",
		files: sections.get("Key files") ?? "",
		notes: [text, above, ...others.map(([heading, body]) => `${heading}:\n${body}`)].filter(Boolean).join("\n\n"),
		...(sections.get("Outcome") && { result: sections.get("Outcome") }),
	};
}

/** An idea is a note; one that a task took up came to something. Castro read any status it did not know as open. */
function noteFrom({ name, header, title, text }: KeptFile, folder?: string) {
	const tasks = headerList(header, "tasks");
	const isOpen = !["taken", "done"].includes(headerText(header, "status") ?? "");
	return {
		...(folder && { folder }),
		id: name,
		title: title || oneLine(text).slice(0, 80) || name,
		...(text && { words: text }),
		state: isOpen ? "inbox" : "done",
		made: timeOf(header, "added") ?? LONG_AGO,
		...(!isOpen && { result: tasks.length > 0 ? `Became the task ${tasks.join(", ")}` : "Done" }),
	};
}

/** A lesson's own text with why it was learned, and for a preference the change it proposes. */
function lessonText({ text, sections }: KeptFile): string {
	return [text, ...[...sections].flatMap(([heading, body]) => (body ? [`${heading}: ${body}`] : []))]
		.filter(Boolean)
		.join("\n\n");
}

/** Lessons you accepted are rules, and those that still waited for you are records, found when they fit the work. */
function lessonsFrom(kept: readonly KeptFile[], folder?: string) {
	const where = folder ? { folder } : {};
	const withStatus = (status: string) => kept.filter(({ header }) => headerText(header, "status") === status);
	return {
		rules: withStatus("accepted").map((lesson) => ({
			...where,
			id: lesson.name,
			text: [lesson.title, lessonText(lesson)].filter(Boolean).join("\n\n"),
		})),
		records: withStatus("proposed").map((lesson) => ({
			...where,
			id: lesson.name,
			summary: lesson.title || lesson.name,
			body: lessonText(lesson),
			created: timeOf(lesson.header, "added") ?? LONG_AGO,
		})),
	};
}

/** Everything Castro kept, as kalfa's import reads it. */
export function earlierDocument(home: string = homedir()) {
	const root = join(home, ".castro");
	const projects = projectDirs(home).map((dir) => ({ dir, folder: readProjectFile(dir)?.main ?? dir }));
	const lessons = [
		lessonsFrom(keptIn(join(root, "lessons"))),
		...projects.map(({ dir, folder }) => lessonsFrom(keptIn(join(dir, "lessons")), folder)),
	];
	return {
		protocol: 1,
		from: "castro",
		tasks: projects.flatMap(({ dir, folder }) => tasksIn(dir).map((task) => taskFrom(task, folder))),
		rules: lessons.flatMap(({ rules }) => rules),
		records: lessons.flatMap(({ records }) => records),
		notes: [
			...keptIn(join(root, "ideas")).map((idea) => noteFrom(idea)),
			...projects.flatMap(({ dir, folder }) => keptIn(join(dir, "ideas")).map((idea) => noteFrom(idea, folder))),
		],
	};
}

/** How much of that there is. */
export function earlierCount(home: string = homedir()): number {
	const { tasks, rules, records, notes } = earlierDocument(home);
	return tasks.length + rules.length + records.length + notes.length;
}

export interface MoveReport {
	added: { kind: "task" | "rule" | "record" | "note"; id: string; layer: string }[];
	there: { id: string }[];
	left: { kind: string; id: string; why: string }[];
}

/** Moves what Castro kept into kalfa, or with `isTrial` says what that would do and writes nothing. */
export function moveEarlier(isTrial: boolean, home: string = homedir()): Promise<MoveReport> {
	const run: KalfaRun = { cwd: home, input: JSON.stringify(earlierDocument(home)), timeoutMs: 120_000 };
	return kalfaJson<MoveReport>(["setup", "import", ...(isTrial ? ["--dry-run"] : [])], run);
}

/** The same trial as kalfa says it to a person. */
export function describeMove(home: string = homedir()): Promise<string> {
	return kalfa(["setup", "import", "--dry-run"], { cwd: home, input: JSON.stringify(earlierDocument(home)) });
}

export interface EarlierTask {
	name: string;
	status: "open" | "finished";
	finished?: number;
}

/** The tasks Castro kept for a project, by the ids it gave them, which checkpoints from then name. */
export function earlierTasks(project: string): Map<string, EarlierTask> {
	return new Map(
		tasksIn(project).flatMap(({ name, header }) => {
			const id = headerText(header, "id");
			const finished = Date.parse(headerText(header, "finished") ?? "");
			const status = headerText(header, "status") === "finished" ? "finished" : "open";
			return id ? [[id, { name, status, ...(!Number.isNaN(finished) && { finished }) }] as const] : [];
		}),
	);
}
