// Tasks as kalfa keeps them (CONTEXT.md, "Task"; ADR-0031), for the screens that show them: the message box, /task, the
// landing and the orchestrator. Castro asks kalfa for all of them at once and draws from what it said last, so a screen
// never waits; whoever shows them asks again as they open and when kalfa's files change (src/tasks/watch.ts). Every
// change is a command of kalfa.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { usesKalfa } from "../kalfa/choice.ts";
import { KalfaError, type KalfaRun, kalfa, kalfaJson } from "../kalfa/program.ts";
import { projectDirs, readProjectFile, workspaceOf } from "../workspace.ts";

export interface Step {
	text: string;
	done: boolean;
}

export interface Task {
	/** What names it, as in castro --task. */
	id: string;
	/** Castro's folder of the project it belongs to; empty for one whose project is not on this machine. */
	project: string;
	/** What kalfa names the project by. */
	key: string;
	/** What the project is called, as castro. */
	label: string;
	/** The project's folder, where kalfa knows it. */
	folder?: string;
	status: "open" | "finished";
	goal: string;
	/** What is true once it is done. */
	doneWhen?: string;
	/** When it was started, last written and finished, in milliseconds since the epoch. */
	created: number;
	worked: number;
	finished?: number;
	branches: string[];
	steps: Step[];
	/** What comes next, in one line. */
	next?: string;
	/** Its file, which you can open in the editor. */
	file: string;
}

/** A task in kalfa's JSON, as much of it as Castro shows. */
interface KalfaTask {
	id: string;
	goal: string;
	status: "open" | "closed";
	branches: string[];
	doneWhen?: string;
	started: string;
	startedAt?: string;
	closed?: string;
	closedAt?: string;
	updated: string;
	record: string;
	next?: string;
	live?: { steps: Step[] };
	/** The project's key, as github.com/kinesium/castro, and its folder. */
	project?: string;
	folder?: string;
}

/** How long an open task can go untouched before it shows as stale. */
export const STALE_MS = 14 * 24 * 60 * 60 * 1000;

const MAX_ID = 40;

/** A task's id made of what you typed, cut at a word's end: Fix the login becomes fix-the-login. Empty where no letter of it can be in one. */
export function asTaskId(text: string): string {
	const id = text
		.toLowerCase()
		.replace(/[^a-z0-9._-]+/g, "-")
		.replace(/^[^a-z0-9]+|[-.]+$/g, "");
	if (id.length <= MAX_ID) return id;
	const lastWord = id.lastIndexOf("-", MAX_ID);
	return id.slice(0, lastWord > 0 ? lastWord : MAX_ID).replace(/[-.]+$/, "");
}

/** Castro's folder of the projects that kalfa names by a key, from what each folder says it is of. */
function projectsByKey(home: string): Map<string, string> {
	return new Map(
		projectDirs(home).flatMap((dir) => {
			const identity = readProjectFile(dir)?.identity;
			return identity ? [[identity.toLowerCase(), dir] as const] : [];
		}),
	);
}

/** Castro's folder of the project in each folder, which git is asked for once, as it takes several processes. */
const projectAt = new Map<string, string>();

function projectOf({ project = "", folder }: KalfaTask, byKey: ReadonlyMap<string, string>, home: string): string {
	const found = folder && projectAt.get(folder);
	if (found) return found;
	if (folder && existsSync(folder)) {
		try {
			const { projectDir } = workspaceOf(folder, home);
			projectAt.set(folder, projectDir);
			return projectDir;
		} catch {}
	}
	return byKey.get(project) ?? "";
}

function taskOf(task: KalfaTask, project: string): Task {
	const finished = task.closedAt ?? task.closed;
	return {
		id: task.id,
		project,
		key: task.project ?? "",
		label: (task.folder ?? task.project ?? "").split("/").at(-1) ?? "",
		...(task.folder && { folder: task.folder }),
		status: task.status === "open" ? "open" : "finished",
		goal: task.goal,
		...(task.doneWhen && { doneWhen: task.doneWhen }),
		created: Date.parse(task.startedAt ?? task.started),
		worked: Date.parse(task.updated),
		...(finished && { finished: Date.parse(finished) }),
		branches: task.branches,
		steps: task.live?.steps ?? [],
		...(task.next && { next: task.next }),
		file: task.record,
	};
}

/** What kalfa said last. */
let known: readonly Task[] = [];
let loading: Promise<readonly Task[]> | undefined;
let again = false;
const listeners = new Set<() => void>();

/** Calls back each time kalfa said which tasks there are; returns how to stop. */
export function onTasksKnown(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

/** Asks kalfa for every project's tasks. Asked while it is asking, it asks once more after that. */
export function loadTasks(home: string = homedir()): Promise<readonly Task[]> {
	if (loading) {
		again = true;
		return loading;
	}
	const load = async (): Promise<readonly Task[]> => {
		do {
			again = false;
			if (!usesKalfa(home)) {
				known = [];
				continue;
			}
			const { tasks } = await kalfaJson<{ tasks: KalfaTask[] }>(["planner", "task", "list", "--all"], { cwd: home });
			const byKey = projectsByKey(home);
			known = tasks.map((task) => taskOf(task, projectOf(task, byKey, home)));
		} while (again);
		for (const listener of listeners) listener();
		return known;
	};
	loading = load().finally(() => {
		loading = undefined;
	});
	return loading;
}

/** Every task of a project that kalfa told of. */
export function listTasks(project: string): Task[] {
	return known.filter((task) => task.project === project);
}

/** Every project's open tasks, or one's, the latest worked on first. */
export function openTasks(project?: string): Task[] {
	return known
		.filter((task) => task.status === "open" && (project === undefined || task.project === project))
		.sort((a, b) => b.worked - a.worked);
}

export function findTask(project: string, id: string): Task | undefined {
	return known.find((task) => task.id === id && task.project === project);
}

/** The task of the project that kalfa names so, or without a name of the given one. */
export function findTaskByKey(id: string, key: string | undefined, project = ""): Task | undefined {
	return known.find((task) => task.id === id && (key === undefined ? task.project === project : task.key === key));
}

/** The task a session works on, by its id and the folder it runs in; none where kalfa says there is none. Throws where it does not answer. */
export async function taskOfSession(run: KalfaRun): Promise<string | undefined> {
	try {
		return (await kalfaJson<{ task: KalfaTask }>(["planner", "task", "show"], run)).task.id;
	} catch (error) {
		if (error instanceof KalfaError && error.code !== undefined) return undefined;
		throw error;
	}
}

/** What an agent that goes on with a task reads of it: where it stands, and what comes next. */
export function taskBrief(id: string, run: KalfaRun): Promise<string> {
	return kalfa(["planner", "task", "show", "--brief", "--task", id], run);
}

export function isStale(task: Task, now: number = Date.now()): boolean {
	return task.status === "open" && now - task.worked > STALE_MS;
}

export interface Progress {
	done: number;
	total: number;
}

export function progress({ steps }: Pick<Task, "steps">): Progress {
	return { done: steps.filter(({ done }) => done).length, total: steps.length };
}

/** A task's name with its steps' progress, as the message box, Casterm and the orchestrator show it: fix-login 2/5. */
export function taskLabel(task: Pick<Task, "id" | "steps">): string {
	const { done, total } = progress(task);
	return total > 0 ? `${task.id} ${done}/${total}` : task.id;
}

export interface NewTask {
	goal: string;
	id?: string;
	/** Its branches where they are not the one the folder is on. */
	branches?: readonly string[];
}

/** Starts a task in the folder of the run, and gives its id. */
export async function createTask({ goal, id, branches }: NewTask, run: KalfaRun): Promise<string> {
	const named = branches?.flatMap((branch) => ["--branch", branch]) ?? [];
	const said = await kalfa(
		["planner", "task", "start", ...named, ...(id ? ["--task", id] : []), "--", goal || id || ""],
		// Yours, not an agent's, so it needs no finish line yet.
		{ ...run, session: undefined },
	);
	const started = /^Task (\S+) started/.exec(said)?.[1];
	if (!started) throw new Error(`kalfa said "${said}" of the new task`);
	return started;
}

/** Makes a task the one of the session, and gives what its agent should read of that. */
export function switchTask(id: string, run: KalfaRun): Promise<string> {
	return kalfa(["planner", "task", "switch", id], run);
}

/** Closes a task, with your words on what came of it. */
export async function closeTask(task: Task, outcome: string, run: KalfaRun): Promise<void> {
	const answer = task.doneWhen ? `\n**Done when:** holds — ${outcome}\n` : "";
	await kalfa(["planner", "task", "close", "--task", task.id], { ...run, input: `**Done:** ${outcome}\n${answer}` });
}

export async function reopenTask(task: Task, run: KalfaRun): Promise<void> {
	await kalfa(["planner", "task", "reopen", "--task", task.id], run);
}

export async function removeTask(task: Task, run: KalfaRun): Promise<void> {
	await kalfa(["planner", "task", "remove", task.id], run);
}

export async function addBranch(id: string, branch: string, run: KalfaRun): Promise<void> {
	await kalfa(["planner", "task", "update", "--task", id, "--add-branch", branch], run);
}
