// The one dialog finishing a task asks (the spec's "Tasks and sessions"): its outcome, when you finish it yourself, and
// whether to delete its local branches and the worktrees on them, each ticked only when nothing would be lost, with
// what it would lose. Enter finishes; Esc leaves everything as it is. A handoff that sets it aside takes what you chose
// so far, and the dialog opens again with it in the continued session.
import {
	type Component,
	type Input,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { type KeyHint, Sheet } from "../tui/hollow.ts";
import { cut, type Line, mark, raw, run, toText } from "../tui/ink.ts";
import { Motion } from "../tui/motion.ts";
import { fieldOf } from "../tui/overlay-parts.ts";
import { mixed, type Paint } from "../tui/tones.ts";
import type { DeleteChoice, FinishingPlan } from "./finishing.ts";

export interface FinishChoices {
	outcome: string;
	ticked: DeleteChoice[];
}

/** What the dialog holds, to open it again as you left it, as in the session a handoff carries on in. */
export interface FinishState {
	outcome: string;
	/** What was ticked to delete, each as choiceKey says, or the plan's own ticks when it was not known yet. */
	ticked?: string[];
	selected: number;
}

/** A choice to delete, as the same branch or worktree is known by in a plan made again. */
function choiceKey(choice: DeleteChoice): string {
	return `${choice.kind} ${choice.target}`;
}

export interface FinishViewOptions {
	task: string;
	/** Whether to ask for the outcome, as when you finish the task yourself. */
	askOutcome: boolean;
	/** Whether the task is finished already, as when the agent finished it, so Esc only skips the rest. */
	finished: boolean;
	plan: Promise<FinishingPlan>;
	/** What you chose before a handoff set the dialog aside. */
	restore?: FinishState;
	paint: () => Paint;
	requestRender: () => void;
	done: (choices: FinishChoices | undefined) => void;
	height: () => number;
}

type Item = { kind: "outcome" } | { kind: "choice"; choice: DeleteChoice };

export class FinishView implements Component {
	readonly #options: FinishViewOptions;
	readonly #sheet = new Sheet();
	readonly #motion: Motion;
	readonly #outcome: Input;
	readonly #ticked = new Set<DeleteChoice>();
	#plan: FinishingPlan | undefined;
	#planError: string | undefined;
	#selected = 0;
	#scroll = 0;

	constructor(options: FinishViewOptions) {
		this.#options = options;
		this.#motion = new Motion(options.requestRender);
		this.#outcome = fieldOf(options.paint, "in a few words, as Merged as #30");
		const { restore } = options;
		if (restore) {
			this.#outcome.setValue(restore.outcome);
			this.#selected = restore.selected;
		}
		this.#outcome.focused = this.#items()[this.#selected]?.kind === "outcome";
		options.plan
			.then(
				(plan) => {
					this.#plan = plan;
					const ticked = restore?.ticked;
					for (const choice of plan.choices) {
						if (ticked ? ticked.includes(choiceKey(choice)) : choice.ticked) this.#ticked.add(choice);
					}
				},
				(error: Error) => {
					this.#planError = error.message;
				},
			)
			.finally(() => {
				// What was selected in a plan made earlier may be past the end of this one.
				this.#selected = Math.min(this.#selected, Math.max(0, this.#items().length - 1));
				options.requestRender();
			});
	}

	dispose(): void {
		this.#motion.dispose();
	}

	/** What you chose so far, to open the dialog again with. */
	state(): FinishState {
		return {
			outcome: this.#outcome.getValue(),
			ticked: this.#plan ? [...this.#ticked].map(choiceKey) : this.#options.restore?.ticked,
			selected: this.#selected,
		};
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		// A click on what you are on changes it, so a second one does no more.
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key), "");
	}

	#goTo(item: number): void {
		if (item === this.#selected && this.#items()[item]?.kind !== "outcome") this.handleInput(" ");
		this.#selected = item;
		this.#outcome.focused = this.#items()[item]?.kind === "outcome";
	}

	#items(): Item[] {
		return [
			...(this.#options.askOutcome ? [{ kind: "outcome" as const }] : []),
			...(this.#plan?.choices ?? []).map((choice) => ({ kind: "choice" as const, choice })),
		];
	}

	handleInput(data: string): void {
		const items = this.#items();
		const item = items[this.#selected];
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) this.#options.done(undefined);
		else if (matchesKey(data, "enter")) {
			if (!this.#plan && !this.#planError) return;
			this.#options.done({
				outcome: this.#outcome.getValue().trim(),
				ticked: [...this.#ticked],
			});
		} else if (matchesKey(data, "up")) this.#selected = Math.max(0, this.#selected - 1);
		else if (matchesKey(data, "down") || matchesKey(data, "tab"))
			this.#selected = Math.min(items.length - 1, this.#selected + 1);
		else if (item?.kind === "outcome") this.#outcome.handleInput(data);
		else if (item?.kind === "choice" && data === " ") {
			if (this.#ticked.has(item.choice)) this.#ticked.delete(item.choice);
			else this.#ticked.add(item.choice);
		}
		this.#outcome.focused = this.#items()[this.#selected]?.kind === "outcome";
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const { tones } = paint;
		const items = this.#items();
		const keys: KeyHint[] = [
			["↵", "finish"],
			["↑↓", "choose"],
		];
		if (items.some((item) => item.kind !== "outcome")) keys.push(["space", "change"]);
		keys.push(["esc", this.#options.finished ? "skip" : "leave it open"]);
		return this.#sheet.draw(
			paint,
			width,
			{ title: `Finish ${this.#options.task}`, keys, most: this.#options.height(), edge: tones.asks },
			(inner, room) => {
				const body = this.#body(paint, inner);
				// The body scrolls, keeping what you are on in view.
				const first = body.findIndex((each) => each.item === this.#selected);
				const last = body.findLastIndex((each) => each.item === this.#selected);
				const lines = Math.max(1, room - 2);
				if (first !== -1 && first < this.#scroll) this.#scroll = first;
				if (last !== -1 && last >= this.#scroll + lines) this.#scroll = Math.min(first, last - lines + 1);
				this.#scroll = Math.max(0, Math.min(this.#scroll, body.length - lines));
				const below = body.length - lines - this.#scroll;
				const more = (count: number, sign: string) => (count > 0 ? paint.fg(tones.faint, `${sign} ${count} more`) : "");
				const shown = body.slice(this.#scroll, this.#scroll + lines).map(({ line, item }) => ({
					text: toText(line, paint.mode),
					go: item === undefined ? undefined : () => this.#goTo(item),
				}));
				return [more(this.#scroll, "↑"), ...shown, more(below, "↓")];
			},
		);
	}

	/** Each line, with the item it belongs to: its own lines, and its section's heading if it comes first. */
	#body(paint: Paint, width: number): { line: Line; item?: number }[] {
		const { text, soft, muted, faint, accent, asks, done, failed, works, line: hair } = paint.tones;
		const items = this.#items();
		const body: { line: Line; item?: number }[] = [];
		let index = 0;
		const add = (line: Line, item?: number) => body.push({ line: cut(line, width), item });
		const section = (title: string, hasItems: boolean) => {
			const item = hasItems ? index : undefined;
			if (body.length > 0) add([], item);
			add([run(title, muted)], item);
		};
		const chooser = (item: number) => (item === this.#selected ? mark("❯ ", accent) : mark("  "));
		if (this.#options.askOutcome) {
			section("What came of it", true);
			add([chooser(index), raw(this.#outcome.render(Math.max(10, width - 4))[0] ?? "")], index++);
		}
		section("Delete", (this.#plan?.choices.length ?? 0) > 0);
		if (this.#planError) add([mark("  "), run(`Could not tell what deleting would lose: ${this.#planError}`, failed)]);
		else if (!this.#plan) {
			const light = mixed(hair, works, 0.3 + 0.7 * this.#motion.breath());
			add([mark("  "), mark("● ", light), run("Checking what deleting would lose", muted)]);
		} else if (this.#plan.choices.length === 0)
			add([mark("  "), run("No local branches or worktrees of its own.", faint)]);
		else
			for (const choice of this.#plan.choices) {
				const isHere = index === this.#selected;
				const isTicked = this.#ticked.has(choice);
				const why = choice.loss ?? choice.note;
				add(
					[
						chooser(index),
						mark(isTicked ? "● " : "○ ", isTicked ? done : faint),
						run(`${choice.kind === "branch" ? "branch" : "worktree"} ${choice.target}`, isHere ? text : soft, {
							bold: isHere,
						}),
						...(why ? [run(`  ${why}`, choice.loss ? asks : faint)] : []),
					],
					index++,
				);
			}
		// What follows the last item, such as a section with none of its own, shows with it, so moving down reaches it.
		const lastTagged = body.findLastIndex((each) => each.item !== undefined);
		for (const each of body.slice(lastTagged + 1)) each.item = items.length > 0 ? items.length - 1 : undefined;
		return body;
	}
}
