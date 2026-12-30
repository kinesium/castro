// /note in the agent (the spec's "Notes"): the project's notes that no task came of yet, then the general ones, since
// those in work are tasks. Enter takes one up, drafting
// its text into the message editor; n adds one and x marks one done. a shows those that are done, from which o opens
// one again.
import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { type KeyHint, Sheet, type SheetLine } from "../tui/hollow.ts";
import { Motion } from "../tui/motion.ts";
import { Asker, listRow, Notes, named, scrolled } from "../tui/overlay-parts.ts";
import { ago } from "../tui/times.ts";
import type { Paint } from "../tui/tones.ts";
import type { Note } from "./notes.ts";
import type { ActionDone } from "./task-view.ts";

export interface NoteListSource {
	/** The project's notes, then the general ones, whatever came of them. */
	notes(): readonly Note[];
	watch(changed: () => void): () => void;
}

export interface NoteActions {
	takeUp(note: Note): Promise<ActionDone>;
	add(text: string): Promise<ActionDone>;
	done(note: Note): Promise<ActionDone>;
	reopen(note: Note): Promise<ActionDone>;
}

export interface NoteViewOptions {
	source: NoteListSource;
	actions: NoteActions;
	/** The project's name, or undefined where notes are general. */
	project: string | undefined;
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	height: () => number;
	now?: () => number;
}

type Row = { kind: "heading"; text: string } | { kind: "note"; note: Note };

export class NoteView implements Component {
	readonly #options: NoteViewOptions;
	readonly #sheet = new Sheet();
	readonly #now: () => number;
	readonly #motion: Motion;
	readonly #said: Notes;
	readonly #asker = new Asker();
	readonly #stopWatching: () => void;
	#shown: Note[] = [];
	#rows: Row[] = [];
	#closed = false;
	#selected: string | undefined;
	#scroll = 0;
	#busy = false;

	constructor(options: NoteViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#motion = new Motion(options.requestRender);
		this.#said = new Notes(this.#motion);
		this.#refresh();
		this.#stopWatching = options.source.watch(() => {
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
		const all = this.#options.source.notes();
		this.#shown = all.filter((note) => (note.status === "open") !== this.#closed);
		const own = this.#shown.filter((note) => !note.general);
		const general = this.#shown.filter((note) => note.general);
		this.#rows = [
			...(own.length > 0 && general.length > 0
				? [{ kind: "heading" as const, text: this.#options.project ?? "" }]
				: []),
			...own.map((note) => ({ kind: "note" as const, note })),
			...(general.length > 0 ? [{ kind: "heading" as const, text: "For every project" }] : []),
			...general.map((note) => ({ kind: "note" as const, note })),
		];
		const ordered = this.#ordered();
		if (!ordered.some((note) => note.id === this.#selected)) this.#selected = ordered[0]?.id;
	}

	#ordered(): Note[] {
		return this.#rows.flatMap((row) => (row.kind === "note" ? [row.note] : []));
	}

	get selected(): Note | undefined {
		return this.#shown.find((note) => note.id === this.#selected);
	}

	#move(step: number): void {
		const ordered = this.#ordered();
		if (ordered.length === 0) return;
		const index = Math.max(
			0,
			ordered.findIndex((note) => note.id === this.#selected),
		);
		this.#selected = ordered[Math.min(ordered.length - 1, Math.max(0, index + step))]?.id;
	}

	#act(run: () => Promise<ActionDone>): void {
		if (this.#busy) return;
		this.#busy = true;
		void run()
			.then(
				(done) => {
					if (done.close) this.#options.close();
					else if (done.said) this.#said.say(done.said);
				},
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
		const note = this.selected;
		const { actions } = this.#options;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) this.#options.close();
		else if (matchesKey(data, "up") || typed === "k") this.#move(-1);
		else if (matchesKey(data, "down") || typed === "j") this.#move(1);
		else if (typed === "a") {
			this.#closed = !this.#closed;
			this.#selected = undefined;
			this.#refresh();
		} else if (typed === "n")
			this.#asker.text("new note", "", (text) => {
				if (text) this.#act(() => actions.add(text));
			});
		else if (note) {
			if (matchesKey(data, "enter") && !this.#closed) this.#act(() => actions.takeUp(note));
			else if (typed === "o" && this.#closed) this.#act(() => actions.reopen(note));
			else if (typed === "x" && !this.#closed) this.#act(() => actions.done(note));
		}
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const { project, source, height } = this.#options;
		const open = source.notes().filter((note) => note.status === "open").length;
		const keys: KeyHint[] = this.#closed
			? [
					["o", "open again"],
					["a", "open ones"],
					["esc", "close"],
				]
			: [
					["↵", "take up"],
					["n", "new"],
					["x", "done"],
					["a", "done ones"],
					["esc", "close"],
				];
		return this.#sheet.draw(
			paint,
			width,
			{
				title: this.#closed ? "Notes that are done" : "Notes",
				right: paint.fg(paint.tones.muted, `${project ? `${project} · ` : ""}${open} open`),
				keys: this.#asker.keys ?? keys,
				said: this.#said.text(paint),
				most: height(),
			},
			(inner, room) => {
				const asks = this.#asker.lines(paint, inner);
				return ["", ...this.#list(paint, inner, Math.max(2, room - 2 - asks.length)), ...asks, ""];
			},
		);
	}

	#list(paint: Paint, width: number, room: number): SheetLine[] {
		const { soft, faint, muted } = paint.tones;
		if (this.#rows.length === 0)
			return this.#closed
				? [paint.fg(soft, "No notes that are done.")]
				: [paint.fg(soft, "No open notes."), paint.fg(faint, "n adds one, as /note <text> and castro note <text> do.")];
		const now = this.#now();
		const lines = this.#rows.map((row) =>
			row.kind === "heading"
				? { text: paint.fg(muted, row.text) }
				: {
						id: row.note.id,
						text: this.#line(paint, row.note, width, now),
						go: () => {
							this.#selected = row.note.id;
						},
					},
		);
		const selected = lines.findIndex((line) => "id" in line && line.id === this.#selected);
		const shown = scrolled(lines, selected, room, this.#scroll);
		this.#scroll = shown.scroll;
		return shown.rows;
	}

	#line(paint: Paint, note: Note, width: number, now: number): string {
		const { muted, faint } = paint.tones;
		const status = note.status === "done" ? (note.result ?? "done") : (note.when ?? "");
		return listRow(
			paint,
			width,
			note.id === this.#selected,
			named(paint, note.title, note.id === this.#selected),
			`${status ? `${paint.fg(muted, status)}  ` : ""}${paint.fg(faint, `${ago(note.added, now)} ago`)}`,
		);
	}
}
