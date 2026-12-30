// The session's task (the spec's "Tasks and sessions"), which kalfa keeps (ADR-0031): kalfa knows it by the session's
// id, or by the branch its checkout is on, and the agent works on it with kalfa's commands. Castro asks which it is as
// the session starts, after the agent ran kalfa and when kalfa's files change, shows it, adds a branch the session
// switches to, and says when the branch changed under the session.
import { type FSWatcher, watch } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { HANDOFF_MESSAGE, TASK_ENTRY, type TaskEntry } from "../history/entries.ts";
import { usesKalfa } from "../kalfa/choice.ts";
import type { KalfaRun } from "../kalfa/program.ts";
import { log } from "../log.ts";
import { branchOf, defaultBranch, headFile } from "../tasks/git.ts";
import { becameTask, type Note } from "../tasks/notes.ts";
import {
	addBranch,
	asTaskId,
	closeTask,
	createTask,
	findTask,
	loadTasks,
	removeTask,
	reopenTask,
	switchTask,
	type Task,
	taskLabel,
	taskOfSession,
} from "../tasks/tasks.ts";
import { watchKalfa } from "../tasks/watch.ts";
import { ensureProjectDir, folderOnly, rememberProject, type Workspace, workspaceOf } from "../workspace.ts";
import { type BranchSwitch, BranchWatch } from "./branch-watch.ts";
import { setSessionTask } from "./open-session.ts";
import { onUserCommand } from "./user-commands.ts";

/** What tells the agent that the branch changed under it. */
export const BRANCH_MESSAGE = "castro-branch";

/** Lets git write HEAD and its lock before it is read. */
const SETTLE_MS = 100;

/** A shell line that may have changed the session's task. */
const RUNS_KALFA = /\bkalfa\b/;

/** Whether a session carries on another's work from its handoff. */
function carriesOn({ sessionManager }: ExtensionContext): boolean {
	return sessionManager
		.getEntries()
		.some((entry) => entry.type === "custom_message" && entry.customType === HANDOFF_MESSAGE);
}

class TaskSession {
	#pi: ExtensionAPI | undefined;
	#ctx: ExtensionContext | undefined;
	#workspace: Workspace | undefined;
	#base: string | undefined;
	#task: { project: string; id: string } | undefined;
	#headWatcher: FSWatcher | undefined;
	#branchWatch: BranchWatch | undefined;
	#stops: (() => void)[] = [];
	#flagApplied = false;
	#timers = new Set<NodeJS.Timeout>();
	/** The latest asking of kalfa, and the one that waits for that to end, if any. */
	#asking: Promise<void> = Promise.resolve();
	#asksNext: Promise<void> | undefined;
	/** What records a branch the session switched to. */
	#switching: Promise<void> = Promise.resolve();
	#chosen: string | undefined;
	/** The notes you took up, with when, and whether you sent them. */
	#takenUp: { note: Note; at: number; isSent: boolean }[] = [];
	#session: string | undefined;
	/** The task the agent closed in this run, whose dialog waits until the run settles. */
	finishedByAgent: Task | undefined;
	/** The worktree to remove once the agent quits, and the branch it holds. */
	afterQuit: { main: string; worktree: string; branch?: string } | undefined;

	get workspace(): Workspace | undefined {
		return this.#workspace;
	}

	get project(): string | undefined {
		return this.#workspace?.projectDir;
	}

	/** How kalfa is asked for this session; without the session, as you ask it yourself. */
	run(mine = false): KalfaRun {
		const id = mine ? undefined : this.#ctx?.sessionManager.getSessionId();
		return { cwd: this.#ctx?.cwd ?? homedir(), ...(id && { session: id }) };
	}

	/** The session's task as kalfa said it last. */
	current(): Task | undefined {
		const task = this.#task && findTask(this.#task.project, this.#task.id);
		return task?.status === "open" ? task : undefined;
	}

	/** Finds where the session is, at once; its task follows with `refresh`, once kalfa knows the session. */
	start(pi: ExtensionAPI, ctx: ExtensionContext): void {
		this.stop();
		this.#pi = pi;
		this.#ctx = ctx;
		this.#task = undefined;
		this.#chosen = undefined;
		this.finishedByAgent = undefined;
		const session = ctx.sessionManager.getSessionId();
		// A continued session may start the task of a note that the one before it was given.
		if (session !== this.#session && !carriesOn(ctx)) this.#takenUp = [];
		this.#session = session;
		try {
			this.#workspace = workspaceOf(ctx.cwd);
		} catch {
			this.#workspace = folderOnly(ctx.cwd);
		}
		const workspace = this.#workspace;
		if (usesKalfa()) ensureProjectDir(workspace);
		else rememberProject(workspace);
		this.#base = workspace.git ? defaultBranch(workspace.root) : undefined;
		this.#watchBranch(workspace);
		setSessionTask(workspace.projectDir, undefined);
	}

	/** Makes the task that castro --task names the session's, starting one where there is none; says what it did. */
	async applyFlag(typed: string | undefined): Promise<string | undefined> {
		if (typed === undefined || this.#flagApplied) return undefined;
		this.#flagApplied = true;
		if (!usesKalfa()) return "castro --task needs kalfa, which keeps the tasks; /kalfa turns it on";
		const project = this.project as string;
		const named = asTaskId(typed);
		await loadTasks();
		const task = findTask(project, named);
		if (task?.status === "finished") await reopenTask(task, this.run(true));
		const id = task?.id ?? (await createTask({ goal: typed, id: named }, this.run(true)));
		await switchTask(id, this.run());
		if (!task) return `Started the task ${id} for this session`;
		return task.status === "open" ? `This session works on ${id}` : `Opened the finished task ${id} again`;
	}

	/** Follows kalfa's files, so the task shows as it is whoever changes it. */
	follow(): void {
		if (!usesKalfa()) return;
		this.#stops.push(watchKalfa(() => void this.refresh()));
	}

	/** Asks kalfa which task is the session's now, and shows it. One asks at a time, and one more waits at most. */
	refresh(): Promise<void> {
		if (this.#asksNext) return this.#asksNext;
		const next = this.#asking.then(async () => {
			this.#asksNext = undefined;
			try {
				await this.#ask();
			} catch (error) {
				log("tasks", `the session's task is not known: ${(error as Error).message}`);
			}
		});
		this.#asksNext = next;
		this.#asking = next;
		return next;
	}

	/** Once what is being asked of kalfa is answered. */
	async known(): Promise<void> {
		await this.#switching;
		await this.#asking;
	}

	/** A note whose work you drafted into your message; it is work in hand once you sent it and a task came of it. */
	takeUp(note: Note): void {
		this.#takenUp.push({ note, at: Date.now(), isSent: false });
	}

	/** You sent a message, so a note that is no longer in it was not taken up after all. */
	sent(message: string): void {
		this.#takenUp = this.#takenUp
			.map((taken) => ({ ...taken, isSent: taken.isSent || message.includes(taken.note.title.replace(/…$/, "")) }))
			.filter(({ isSent }) => isSent);
	}

	async #ask(): Promise<void> {
		const ctx = this.#ctx;
		const project = this.project;
		if (!ctx || !project || !usesKalfa()) return;
		const before = this.#task;
		const [id] = await Promise.all([taskOfSession(this.run()), loadTasks()]);
		if (this.#ctx !== ctx) return;
		const now = id === undefined ? undefined : findTask(project, id);
		const gone = before && findTask(before.project, before.id);
		if (gone?.status === "finished" && now?.id !== gone.id) this.finishedByAgent = gone;
		this.#task = now?.status === "open" ? { project, id: now.id } : undefined;
		if (this.#task?.id !== before?.id) this.#changedTask(project);
		this.#publish();
	}

	/** Keeps in the session which task it works on now, for its history, and ties the notes to it that a new one came of. */
	#changedTask(project: string): void {
		const id = this.#task?.id;
		this.#pi?.appendEntry<TaskEntry>(TASK_ENTRY, id === undefined ? { id: null } : { id, project, name: id });
		if (id === undefined) return;
		log("tasks", `the session works on the task ${id}`);
		const task = findTask(project, id);
		if (!task) return;
		const cameOf = this.#takenUp.filter(({ isSent, at }) => isSent && task.created >= at);
		this.#takenUp = this.#takenUp.filter((taken) => !cameOf.includes(taken));
		for (const { note } of cameOf) {
			becameTask(note, task, this.run(true)).catch((error: Error) =>
				log("tasks", `the note ${note.id} is not tied to it: ${error.message}`),
			);
		}
	}

	stop(): void {
		this.#headWatcher?.close();
		this.#headWatcher = undefined;
		for (const stop of this.#stops.splice(0)) stop();
		this.#branchWatch = undefined;
		for (const timer of this.#timers) clearTimeout(timer);
		this.#timers.clear();
		this.#ctx = undefined;
	}

	#later(fn: () => void): void {
		const timer = setTimeout(() => {
			this.#timers.delete(timer);
			fn();
		}, SETTLE_MS);
		timer.unref();
		this.#timers.add(timer);
	}

	/** Has the message box, Casterm and the orchestrator show the session's task. */
	#publish(): void {
		const task = this.current();
		setSessionTask(this.project, task && { id: task.id, name: task.id, label: taskLabel(task) });
	}

	#watchBranch(workspace: Workspace): void {
		const head = workspace.git ? headFile(workspace.root) : undefined;
		if (!head) return;
		const watcher = new BranchWatch(() => branchOf(head), {
			own: (change) => {
				this.#switching = this.#ownSwitch(change);
			},
			elsewhere: (change) => this.#switchedElsewhere(change),
		});
		this.#branchWatch = watcher;
		this.#stops.push(onUserCommand({ started: () => watcher.started(), ended: () => watcher.ended() }));
		try {
			const files = watch(dirname(head), { persistent: false }, (_event, file) => {
				if (file === "HEAD") this.#later(() => watcher.check());
			});
			files.on("error", () => files.close());
			this.#headWatcher = files;
		} catch {}
	}

	/** A command of the session starts or ends, for the branch watch. */
	commandStarted(): void {
		this.#branchWatch?.started();
	}

	/** One that ran kalfa may have changed the session's task. */
	commandEnded(command?: string): void {
		this.#branchWatch?.ended();
		if (command && RUNS_KALFA.test(command)) void this.refresh();
	}

	settled(): void {
		this.#branchWatch?.settle();
	}

	async #ownSwitch({ to }: BranchSwitch): Promise<void> {
		const task = this.current();
		if (task && to && to !== this.#base && !task.branches.includes(to)) {
			try {
				await addBranch(task.id, to, this.run());
				log("tasks", `the task ${task.id} has the branch ${to}, which its session switched to`);
			} catch (error) {
				log("tasks", `the branch ${to} was not added to ${task.id}: ${(error as Error).message}`);
			}
		}
		await this.refresh();
	}

	#switchedElsewhere({ from, to }: BranchSwitch): void {
		const task = this.current();
		const name = (branch: string | undefined) => branch ?? "a detached HEAD";
		const foreign = task && to && !task.branches.includes(to) ? `, which is not a branch of its task ${task.id}` : "";
		const text = `This checkout's branch changed from ${name(from)} to ${name(to)} outside this session, as by another agent or a command elsewhere${foreign}. Check which branch you are on before you commit.`;
		log("tasks", `the branch changed from ${name(from)} to ${name(to)} outside the session`);
		const pi = this.#pi;
		const ctx = this.#ctx;
		if (!pi || !ctx) return;
		if (ctx.hasUI) ctx.ui.notify(`The branch changed to ${name(to)} outside this session${foreign}`, "warning");
		pi.sendMessage(
			{ customType: BRANCH_MESSAGE, content: text, display: true },
			{ deliverAs: ctx.isIdle() ? "nextTurn" : "steer" },
		);
	}

	/** Makes a task the session's, as you chose it; the agent reads of it with your next message. */
	async switchTo(id: string): Promise<void> {
		this.#chosen = await switchTask(id, this.run());
		await this.refresh();
	}

	/** What the agent should read of the task you chose, once. */
	takeChosen(): string | undefined {
		const chosen = this.#chosen;
		this.#chosen = undefined;
		return chosen;
	}

	/** Starts a task for the session, as you wrote it. */
	async create(goal: string): Promise<string> {
		const id = await createTask({ goal }, this.run(true));
		await this.switchTo(id);
		return id;
	}

	/** Closes a task with your words on what came of it. */
	async finish(task: Task, outcome: string): Promise<void> {
		await closeTask(task, outcome, { cwd: task.folder ?? this.run().cwd });
		await this.refresh();
		this.finishedByAgent = undefined;
	}

	async reopen(task: Task): Promise<void> {
		await reopenTask(task, { cwd: task.folder ?? this.run().cwd });
		await this.refresh();
	}

	async remove(task: Task): Promise<void> {
		await removeTask(task, { cwd: task.folder ?? this.run().cwd });
		await this.refresh();
	}
}

export const taskSession = new TaskSession();
