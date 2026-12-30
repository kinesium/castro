// The session's task in the agent (the spec's "Tasks and sessions"): castro --task, /task, /note and /learned, which
// show and change what kalfa keeps (ADR-0031), and the finishing dialog, which offers to delete a finished task's
// branches and worktrees. Without kalfa each says how to turn it on.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { quitsForGood } from "../casterm/reporting.ts";
import type { AfterRunQuestion } from "../handoffs/after-run.ts";
import { usesKalfa } from "../kalfa/choice.ts";
import { log } from "../log.ts";
import { openSessions } from "../sessions/open-sessions.ts";
import { type FinishChoices, type FinishState, FinishView } from "../tasks/finish-view.ts";
import { applyFinishing, type FinishingPlan, finishingPlan, removeAfterQuit } from "../tasks/finishing.ts";
import { LEARNED_DAYS, type Learned, loadLearned, undoLearned } from "../tasks/learned.ts";
import { LearnedView } from "../tasks/learned-view.ts";
import { NoteView } from "../tasks/note-view.ts";
import { addNote, finishNote, loadNotes, type Note, reopenNote, withoutBegun } from "../tasks/notes.ts";
import { type ActionDone, TaskView } from "../tasks/task-view.ts";
import { findTaskByKey, listTasks, loadTasks, openTasks, type Task } from "../tasks/tasks.ts";
import { watchKalfa } from "../tasks/watch.ts";
import { projectLabel } from "../workspace.ts";
import { askAfterRun } from "./handoff.ts";
import { Noted } from "./look/noted.ts";
import { editOwnFile } from "./own-files.ts";
import { rising, SHEET, sheetHeight, sheetPaint, showOwnOverlay } from "./own-overlays.ts";
import { BRANCH_MESSAGE, taskSession } from "./task-session.ts";

/** What each command of kalfa's says where kalfa is off. */
const NEEDS_KALFA = "kalfa keeps tasks, notes, rules and memory, and it is off; /kalfa turns it on";

/** The main checkout of a task's project, from which git is asked when it finishes. */
function mainCheckoutOf(task: Task): string | undefined {
	const workspace = taskSession.workspace;
	return workspace && workspace.projectDir === task.project && workspace.git ? workspace.mainCheckout : undefined;
}

/**
 * The finishing dialog of a task the agent finished, as a question after the run: asked once the run's handoffs are
 * decided, since it needs no model, and asked again as you left it in the continued session of a handoff that sets it
 * aside.
 */
function finishingQuestion(task: Task, restore?: FinishState): AfterRunQuestion<ExtensionContext> {
	return {
		ask: async (ctx, signal) => {
			if (signal.aborted) return finishingQuestion(task, restore);
			try {
				const aside = await finishWithDialog(ctx, task, { byAgent: true, signal, restore });
				return aside && finishingQuestion(task, aside);
			} catch (error) {
				ctx.ui.notify((error as Error).message, "error");
				return undefined;
			}
		},
	};
}

interface FinishOptions {
	byAgent: boolean;
	/** Sets the dialog aside, as a handoff does, which then resolves with what you chose so far. */
	signal?: AbortSignal;
	/** What you chose before a handoff set the dialog aside. */
	restore?: FinishState;
}

function planFor(task: Task, main: string | undefined): Promise<FinishingPlan> {
	if (!main) return Promise.resolve({ main: "", choices: [] });
	const here = taskSession.workspace?.root ?? "";
	return finishingPlan(task, main, { here, sessions: openSessions(), pid: process.pid });
}

/**
 * Finishes a task with its dialog: its outcome when you finish it yourself, and what to delete. A task the agent
 * finished is finished already, so Esc skips the rest; one you finish stays open on Esc. Set aside by the signal, it
 * does nothing and resolves with what you chose so far.
 */
async function finishWithDialog(
	ctx: ExtensionContext,
	task: Task,
	{ byAgent, signal, restore }: FinishOptions,
): Promise<FinishState | undefined> {
	const main = mainCheckoutOf(task);
	const plan = planFor(task, main);
	// The agent's own finishing asks nothing where there is nothing to delete.
	if (byAgent && (await plan.catch(() => undefined))?.choices.length === 0) return undefined;
	let view: FinishView | undefined;
	const show = () =>
		ctx.ui.custom<FinishChoices | "aside" | undefined>((tui, _theme, _keybindings, done) => {
			view = new FinishView({
				task: task.id,
				askOutcome: !byAgent,
				finished: byAgent,
				plan,
				restore,
				paint: sheetPaint,
				requestRender: () => tui.requestRender(),
				done,
				height: () => sheetHeight(tui.terminal.rows, 12),
			});
			signal?.addEventListener("abort", () => done("aside"), { once: true });
			return view;
		}, SHEET);
	// Opened after the agent finished it, the dialog asks you something, so the session shows as waiting meanwhile.
	const choices = byAgent ? await show() : await showOwnOverlay(show);
	if (choices === "aside") return view?.state() ?? restore;
	if (!choices) {
		if (!byAgent) ctx.ui.notify(`${task.id} stays open`, "info");
		return undefined;
	}
	if (!byAgent) await taskSession.finish(task, choices.outcome || "Finished");
	const said = [`Finished ${task.id}`, ...(main ? await deleteTicked(await plan, choices, main) : [])];
	log("tasks", said.join("; "));
	ctx.ui.notify(said.join("\n"), "info");
	return undefined;
}

/** Deletes what you ticked, and says what it did. */
async function deleteTicked(plan: FinishingPlan, { ticked }: FinishChoices, main: string): Promise<string[]> {
	if (ticked.length === 0) return [];
	// Moving a checkout to the default branch is the session's own switch, never one made elsewhere.
	taskSession.commandStarted();
	const outcome = await applyFinishing(plan, ticked, taskSession.workspace?.root ?? "").finally(() =>
		taskSession.commandEnded(),
	);
	if (outcome.afterQuit) taskSession.afterQuit = { main, ...outcome.afterQuit };
	return outcome.said;
}

/** What an action opens once the overlay it was chosen in is closed. */
interface Afterwards {
	run?: () => Promise<void>;
}

function taskActions(ctx: ExtensionContext, after: Afterwards) {
	return {
		use: async (task: Task): Promise<ActionDone> => {
			if (taskSession.current()?.id === task.id) return { said: `This session works on ${task.id} already` };
			await taskSession.switchTo(task.id);
			ctx.ui.notify(`This session works on ${task.id}`, "info");
			return { close: true };
		},
		create: async (goal: string): Promise<ActionDone> => {
			const id = await taskSession.create(goal);
			ctx.ui.notify(`Started the task ${id} for this session`, "info");
			return { close: true };
		},
		finish: async (task: Task): Promise<ActionDone> => {
			after.run = async () => {
				await finishWithDialog(ctx, task, { byAgent: false });
			};
			return { close: true };
		},
		edit: async (task: Task): Promise<ActionDone> => {
			after.run = () => editOwnFile(ctx, task.file, `The task ${task.id}`);
			return { close: true };
		},
		delete: async (task: Task): Promise<ActionDone> => {
			await taskSession.remove(task);
			return { said: `Deleted ${task.id}` };
		},
		reopen: async (task: Task): Promise<ActionDone> => {
			await taskSession.reopen(task);
			return { said: `Opened ${task.id} again; a shows the open ones` };
		},
	};
}

async function showTasks(ctx: ExtensionContext, project: string): Promise<void> {
	await loadTasks();
	const after: Afterwards = {};
	await showOwnOverlay(() =>
		ctx.ui.custom<void>(
			(tui, _theme, _keybindings, done) =>
				rising(
					tui,
					new TaskView({
						source: {
							tasks: () => listTasks(project),
							current: () => taskSession.current()?.id,
							sessionsOn: (task) =>
								openSessions().filter((record) => record.task?.id === task.id && record.pid !== process.pid).length,
							watch: (changed) => watchKalfa(() => void loadTasks().then(changed, () => undefined)),
						},
						actions: taskActions(ctx, after),
						project: projectLabel(project),
						paint: sheetPaint,
						requestRender: () => tui.requestRender(),
						close: () => done(),
						height: () => sheetHeight(tui.terminal.rows, 10),
					}),
				),
			SHEET,
		),
	);
	await after.run?.();
}

/** A note's text as a draft for your next message. */
function draftOf({ title, text }: Note): string {
	if (!text) return title;
	return text.startsWith(title.replace(/…$/, "")) ? text : `${title}\n\n${text}`;
}

async function showNotes(ctx: ExtensionContext, project: string | undefined): Promise<void> {
	const run = taskSession.run(true);
	const load = async (): Promise<Note[]> => {
		const [found] = await Promise.all([loadNotes(run), loadTasks()]);
		return withoutBegun(found, ({ task }) => task && findTaskByKey(task.id, task.key, project));
	};
	let notes = await load();
	const reload = async () => {
		notes = await load();
	};
	const done = async (said: string): Promise<ActionDone> => {
		await reload();
		return { said };
	};
	const actions = {
		takeUp: async (note: Note): Promise<ActionDone> => {
			const draft = ctx.ui.getEditorText();
			ctx.ui.setEditorText(draft.trim() ? `${draft.trimEnd()}\n\n${draftOf(note)}` : draftOf(note));
			taskSession.takeUp(note);
			return { close: true };
		},
		add: async (text: string): Promise<ActionDone> => done(`Added "${(await addNote(text, false, run)).title}"`),
		done: async (note: Note): Promise<ActionDone> => {
			await finishNote(note, "Done", run);
			return done(`"${note.title}" is done`);
		},
		reopen: async (note: Note): Promise<ActionDone> => {
			await reopenNote(note, run);
			return done(`"${note.title}" is open again`);
		},
	};
	await showOwnOverlay(() =>
		ctx.ui.custom<void>(
			(tui, _theme, _keybindings, close) =>
				rising(
					tui,
					new NoteView({
						source: {
							notes: () => notes,
							watch: (changed) => watchKalfa(() => void reload().then(changed, () => undefined)),
						},
						actions,
						project: project && projectLabel(project),
						paint: sheetPaint,
						requestRender: () => tui.requestRender(),
						close: () => close(),
						height: () => sheetHeight(tui.terminal.rows, 10),
					}),
				),
			SHEET,
		),
	);
}

async function showLearned(ctx: ExtensionContext): Promise<void> {
	const run = taskSession.run(true);
	let learned = await loadLearned(run);
	const reload = async () => {
		learned = await loadLearned(run);
	};
	await showOwnOverlay(() =>
		ctx.ui.custom<void>(
			(tui, _theme, _keybindings, close) =>
				rising(
					tui,
					new LearnedView({
						learned: () => learned,
						watch: (changed) => watchKalfa(() => void reload().then(changed, () => undefined)),
						undo: async (write: Learned): Promise<ActionDone> => {
							await undoLearned(write, run);
							await reload();
							return { said: `Took back ${write.changes.map(({ id }) => id).join(", ")}` };
						},
						paint: sheetPaint,
						requestRender: () => tui.requestRender(),
						close: () => close(),
						height: () => sheetHeight(tui.terminal.rows, 14),
					}),
				),
			SHEET,
		),
	);
}

/** A command's handler, which says what went wrong, and that kalfa is off where it is. */
function withKalfa(run: (args: string, ctx: ExtensionContext) => Promise<void>) {
	return async (args: string, ctx: ExtensionContext): Promise<void> => {
		if (!usesKalfa()) {
			ctx.ui.notify(NEEDS_KALFA, "warning");
			return;
		}
		try {
			await run(args.trim(), ctx);
		} catch (error) {
			ctx.ui.notify((error as Error).message, "error");
		}
	};
}

const TASK_USAGE = "/task shows the project's tasks; /task new <goal> starts one; /task finish finishes this session's";

async function runTask(args: string, ctx: ExtensionContext): Promise<void> {
	const [sub = "", ...rest] = args.split(/\s+/);
	const words = rest.join(" ");
	if (sub === "new") {
		if (words) ctx.ui.notify(`Started the task ${await taskSession.create(words)} for this session`, "info");
		else ctx.ui.notify("/task new <goal> starts a task, as Fix the login", "warning");
	} else if (sub === "finish") {
		const task = taskSession.current();
		if (!task) ctx.ui.notify("This session has no task to finish; /task finishes any of them", "warning");
		else if (ctx.mode === "tui") await finishWithDialog(ctx, task, { byAgent: false });
		else {
			await taskSession.finish(task, words || "Finished");
			ctx.ui.notify(`Finished ${task.id}`, "info");
		}
	} else if (sub) ctx.ui.notify(TASK_USAGE, "warning");
	else if (ctx.mode === "tui") await showTasks(ctx, taskSession.project ?? "");
	else {
		await loadTasks();
		ctx.ui.notify(
			openTasks(taskSession.project ?? "")
				.map(({ id }) => id)
				.join("\n") || "No open tasks.",
			"info",
		);
	}
}

async function runNote(args: string, ctx: ExtensionContext): Promise<void> {
	const general = /(^|\s)--general(\s|$)/.test(args);
	const typed = args.replace(/(^|\s)--general(?=\s|$)/, " ").trim();
	if (typed) {
		const note = await addNote(typed, general, taskSession.run(true));
		ctx.ui.notify(`Added the note "${note.title}"${note.general ? " for every project" : ""}`, "info");
	} else if (ctx.mode === "tui") await showNotes(ctx, taskSession.project);
	else ctx.ui.notify("/note shows the notes in the interactive mode; /note <text> adds one", "info");
}

async function runLearned(_args: string, ctx: ExtensionContext): Promise<void> {
	if (ctx.mode === "tui") {
		await showLearned(ctx);
		return;
	}
	const learned = await loadLearned(taskSession.run(true));
	const lines = learned.flatMap(({ changes }) => changes.map(({ id, summary }) => `${id}: ${summary ?? ""}`));
	ctx.ui.notify(lines.join("\n") || `Nothing new in the last ${LEARNED_DAYS} days.`, "info");
}

/** What /note and /learned were called before kalfa kept what they show, as you may still type them. */
const EARLIER_NAMES = new Map([
	["idea", runNote],
	["lessons", runLearned],
]);

export function tasksInterface(pi: ExtensionAPI): void {
	pi.registerFlag("task", {
		type: "string",
		description: "Work on a task of the project, by its name, starting it if there is none",
	});

	pi.registerMessageRenderer(BRANCH_MESSAGE, (message) => {
		const text = typeof message.content === "string" ? message.content : "";
		return new Noted({ sign: "●", ink: "asks", name: text });
	});

	// Where the session is, which everything after it asks; its task follows once kalfa answers (src/agent/kalfa.ts).
	pi.on("session_start", (_event, ctx) => {
		taskSession.start(pi, ctx);
	});

	pi.on("input", async (event, ctx) => {
		const [, name = "", args = ""] = /^\/(\w+)\s*(.*)$/s.exec(event.text) ?? [];
		const earlier = EARLIER_NAMES.get(name);
		if (!earlier) {
			if (event.source === "interactive") taskSession.sent(event.text);
			return { action: "continue" };
		}
		await withKalfa(earlier)(args, ctx);
		return { action: "handled" };
	});

	pi.on("session_shutdown", async (event) => {
		taskSession.stop();
		const afterQuit = taskSession.afterQuit;
		if (event.reason !== "quit" || !afterQuit) return;
		// A restart, or Casterm's, continues the session in the worktree, which goes only as you quit.
		if (await quitsForGood()) removeAfterQuit(afterQuit.main, afterQuit, process.pid);
	});

	pi.on("tool_call", (event) => {
		if (!event.parentToolCallId) taskSession.commandStarted();
	});
	pi.on("tool_result", (event) => {
		if (!event.parentToolCallId) taskSession.commandEnded(String((event.input as { command?: unknown }).command ?? ""));
	});

	pi.on("agent_settled", async (_event, ctx) => {
		taskSession.settled();
		await taskSession.known();
		const finished = taskSession.finishedByAgent;
		taskSession.finishedByAgent = undefined;
		// Never awaited here, which would hold every later handler of the run's end, the handoffs' among them, until you
		// answer, maybe hours later, once the prompt cache a handoff reads has expired.
		if (finished && ctx.mode === "tui" && mainCheckoutOf(finished)) askAfterRun(finishingQuestion(finished));
	});

	pi.registerCommand("task", {
		description: "The project's tasks: work on one, start, finish, edit or delete one, or open one again",
		getArgumentCompletions: (prefix) =>
			["new", "finish"].filter((word) => word.startsWith(prefix)).map((word) => ({ value: word, label: word })),
		handler: withKalfa(runTask),
	});
	pi.registerCommand("note", {
		description: "Keep a thought for later with /note <text>, --general for every project; /note shows them",
		handler: withKalfa(runNote),
	});
	pi.registerCommand("learned", {
		description: "The rules and records that agents wrote down lately, to take back what you do not want",
		handler: withKalfa(runLearned),
	});
}
