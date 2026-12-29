// The Modules of kalfa to choose from (ADR-0031), as kalfa itself describes them: what is on, what each gives in a
// line, and what the one you are on is in full, with what it needs first and what is turned on with it.
import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
	wrapTextWithAnsi,
} from "@earendil-works/pi-tui";
import { Sheet, type SheetLine } from "../tui/hollow.ts";
import { cut, type Line, mark, run, toText } from "../tui/ink.ts";
import { scrolled } from "../tui/overlay-parts.ts";
import type { Paint } from "../tui/tones.ts";
import { type KalfaModule, toggled } from "./modules.ts";

export interface ModulePickerOptions {
	paint: () => Paint;
	/** The most rows it takes. */
	height: () => number;
	requestRender: () => void;
	/** The names of the Modules you left on, or nothing where you leave it as it is. */
	done: (on: ReadonlySet<string> | undefined) => void;
}

export class ModulePicker implements Component {
	readonly #modules: readonly KalfaModule[];
	readonly #options: ModulePickerOptions;
	readonly #sheet = new Sheet();
	#on: ReadonlySet<string>;
	#selected = 0;
	#scroll = 0;

	constructor(modules: readonly KalfaModule[], options: ModulePickerOptions) {
		this.#modules = modules;
		this.#options = options;
		this.#on = new Set(modules.filter(({ isOn }) => isOn).map(({ name }) => name));
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key), " ");
	}

	handleInput(data: string): void {
		const { done, requestRender } = this.#options;
		const typed = decodePrintableKey(data) ?? data;
		const last = this.#modules.length - 1;
		const here = this.#modules[this.#selected];
		if (matchesKey(data, "up") || typed === "k") this.#selected = Math.max(0, this.#selected - 1);
		else if (matchesKey(data, "down") || typed === "j") this.#selected = Math.min(last, this.#selected + 1);
		else if (typed === " " && here) this.#on = toggled(this.#modules, this.#on, here.name);
		else if (matchesKey(data, "enter")) done(this.#on);
		else if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) done(undefined);
		requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const { muted } = paint.tones;
		return this.#sheet.draw(
			paint,
			width,
			{
				title: "What agents work by",
				right: paint.fg(muted, `${this.#on.size} of ${this.#modules.length} on`),
				keys: [
					["space", "on or off"],
					["↵", "done"],
					["esc", "leave it as it is"],
				],
				most: this.#options.height(),
			},
			(inner, room) => {
				const below = this.#about(paint, inner);
				const named = Math.max(...this.#modules.map(({ title }) => visibleWidth(title)));
				const lines = this.#modules.map((module, index) => this.#line(paint, module, index, named, inner));
				const shown = scrolled(lines, this.#selected, Math.max(3, room - below.length - 2), this.#scroll);
				this.#scroll = shown.scroll;
				return ["", ...shown.rows, ...below, ""];
			},
		);
	}

	#line(paint: Paint, module: KalfaModule, index: number, named: number, width: number): SheetLine {
		const { text, soft, muted, faint, accent, asks, done } = paint.tones;
		const isHere = index === this.#selected;
		const isOn = this.#on.has(module.name);
		const line: Line = [
			isHere ? mark("❯ ", accent) : mark("  "),
			run(isOn ? "● " : "○ ", isOn ? done : faint),
			run(module.title.padEnd(named + 2), isHere ? text : soft, { bold: isHere }),
			run(module.summary, isHere ? soft : muted),
			...(module.first ? [run(`  needs ${module.first}`, asks)] : []),
		];
		const go = () => {
			this.#selected = index;
		};
		return { text: toText(cut(line, width), paint.mode), go };
	}

	/** The one you are on, in full. */
	#about(paint: Paint, width: number): string[] {
		const here = this.#modules[this.#selected];
		if (!here) return [];
		const { muted, faint } = paint.tones;
		const titles = here.requires.map((name) => this.#modules.find((module) => module.name === name)?.title ?? name);
		const said = (words: string, ink: typeof muted) => wrapTextWithAnsi(paint.fg(ink, words), width);
		const facts = [
			...(here.first ? [`Needs ${here.first} before it does anything.`] : []),
			...(titles.length > 0 ? [`Turned on with it: ${titles.join(", ")}.`] : []),
		];
		return [
			"",
			...said(here.description, muted),
			...(facts.length > 0 ? said(facts.join(" "), faint) : []),
			"",
			...said("What is on here is on in every harness of this Mac that uses kalfa.", faint),
		];
	}
}
