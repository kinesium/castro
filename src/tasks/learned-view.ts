// /learned in the agent (the spec's "What agents learn"): the rules and records that agents wrote lately, the newest
// first, with where each holds. What you are on shows whole below; u takes it back, as it counts from when it was
// written.
import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { Sheet, type SheetLine } from "../tui/hollow.ts";
import { type Line, run } from "../tui/ink.ts";
import { Motion } from "../tui/motion.ts";
import { Asker, listRow, Notes, named, scrolled } from "../tui/overlay-parts.ts";
import { ago } from "../tui/times.ts";
import type { Paint } from "../tui/tones.ts";
import { LEARNED_DAYS, type Learned, type LearnedChange } from "./learned.ts";
import type { ActionDone } from "./task-view.ts";

export interface LearnedViewOptions {
	learned(): readonly Learned[];
	/** Calls back when it may have changed; returns how to stop. */
	watch(changed: () => void): () => void;
	undo(learned: Learned): Promise<ActionDone>;
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	height: () => number;
	now?: () => number;
}

/** One rule or record of a write. */
interface Row {
	key: string;
	learned: Learned;
	change: LearnedChange;
}

/** How many lines of what you are on show below the list. */
const MOST_BELOW = 5;

const CHANGED: Record<LearnedChange["change"], string> = { added: "", changed: "changed", removed: "removed" };

/** Where it holds: in every project, or in the one its key names. */
function placeOf({ layer }: LearnedChange): string {
	return layer === "personal" ? "everywhere" : (layer.split("/").at(-1) ?? layer);
}

export class LearnedView implements Component {
	readonly #options: LearnedViewOptions;
	readonly #sheet = new Sheet();
	readonly #now: () => number;
	readonly #motion: Motion;
	readonly #said: Notes;
	readonly #asker = new Asker();
	readonly #stopWatching: () => void;
	#rows: Row[] = [];
	#selected: string | undefined;
	#scroll = 0;
	#busy = false;

	constructor(options: LearnedViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#motion = new Motion(options.requestRender);
		this.#said = new Notes(this.#motion);
		this.#refresh();
		this.#stopWatching = options.watch(() => {
			this.#refresh();
			options.requestRender();
		});
	}

	dispose(): void {
		this.#stopWatching();
		this.#motion.dispose();
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key));
	}

	#refresh(): void {
		this.#rows = this.#options
			.learned()
			.flatMap((learned) =>
				learned.changes.map((change, index) => ({ key: `${learned.commit} ${index}`, learned, change })),
			);
		if (!this.#rows.some(({ key }) => key === this.#selected)) this.#selected = this.#rows[0]?.key;
	}

	get #here(): Row | undefined {
		return this.#rows.find(({ key }) => key === this.#selected);
	}

	#move(step: number): void {
		const index = Math.max(
			0,
			this.#rows.findIndex(({ key }) => key === this.#selected),
		);
		this.#selected = this.#rows[Math.min(this.#rows.length - 1, Math.max(0, index + step))]?.key;
	}

	#undo({ learned }: Row): void {
		if (this.#busy) return;
		this.#busy = true;
		void this.#options
			.undo(learned)
			.then(
				({ said }) => said && this.#said.say(said),
				(error: Error) => this.#said.say(error.message, true),
			)
			.finally(() => {
				this.#busy = false;
				this.#refresh();
				this.#options.requestRender();
			});
	}

	handleInput(data: string): void {
		if (this.#asker.handleInput(data)) {
			this.#options.requestRender();
			return;
		}
		const typed = decodePrintableKey(data) ?? data;
		const here = this.#here;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) this.#options.close();
		else if (matchesKey(data, "up") || typed === "k") this.#move(-1);
		else if (matchesKey(data, "down") || typed === "j") this.#move(1);
		else if (typed === "u" && here) {
			const others = here.learned.changes.length - 1;
			const along = others > 0 ? ` and ${others} written with it` : "";
			this.#asker.yes(`Take back ${here.change.id}${along}?`, () => this.#undo(here));
		}
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		return this.#sheet.draw(
			paint,
			width,
			{
				title: "What agents learned",
				right: paint.fg(paint.tones.muted, `the last ${LEARNED_DAYS} days`),
				keys: this.#asker.keys ?? [
					["u", "take back"],
					["esc", "close"],
				],
				said: this.#said.text(paint),
				most: this.#options.height(),
			},
			(inner, room) => {
				const asks = this.#asker.lines(paint, inner);
				const below = this.#below(paint, inner);
				const list = this.#list(paint, inner, Math.max(2, room - 2 - asks.length - below.length));
				return ["", ...list, ...below, ...asks, ""];
			},
		);
	}

	#below(paint: Paint, width: number): string[] {
		const summary = this.#here?.change.summary;
		return summary ? ["", ...wrapTextWithAnsi(paint.fg(paint.tones.muted, summary), width).slice(0, MOST_BELOW)] : [];
	}

	#list(paint: Paint, width: number, room: number): SheetLine[] {
		const { soft, faint, muted, failed } = paint.tones;
		if (this.#rows.length === 0)
			return [
				paint.fg(soft, "Nothing new."),
				paint.fg(faint, "Agents write down rules you give them, and what they find out that later sessions need."),
			];
		const now = this.#now();
		const lines = this.#rows.map(({ key, learned, change }) => {
			const isHere = key === this.#selected;
			const says: Line = [...named(paint, change.id, isHere), run(`  ${change.kind}`, muted)];
			if (CHANGED[change.change])
				says.push(run(`  ${CHANGED[change.change]}`, change.change === "removed" ? failed : muted));
			const where = `${placeOf(change)}  ${ago(learned.at, now)} ago`;
			return {
				id: key,
				text: listRow(paint, width, isHere, says, paint.fg(faint, where)),
				go: () => {
					this.#selected = key;
				},
			};
		});
		const at = lines.findIndex(({ id }) => id === this.#selected);
		const shown = scrolled(lines, at, room, this.#scroll);
		this.#scroll = shown.scroll;
		return shown.rows;
	}
}
