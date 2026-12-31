// The themes your terminal can wear, each with a few of its colors on its own ground, while the terminal around the list
// wears the one you are on (/look).
import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { Sheet, type SheetLine } from "./hollow.ts";
import { type Line, run } from "./ink.ts";
import { listRow, named, scrolled } from "./overlay-parts.ts";
import type { Paint, Tones } from "./tones.ts";

export interface ThemeChoice {
	id: string;
	name: string;
	/** What there is to say of it, such as that it is yours. */
	about?: string;
	tones: Tones;
}

export interface ThemesViewOptions {
	choices: readonly ThemeChoice[];
	/** The one the terminal wears as the list opens. */
	worn: string | undefined;
	/** What is wrong with files of yours that are no themes. */
	faults: readonly string[];
	paint: () => Paint;
	requestRender: () => void;
	height: () => number;
	/** Has the terminal wear one for you to see. */
	tryOn: (id: string) => void;
	/** The one you keep, or nothing where it is to be as it was. */
	done: (id: string | undefined) => void;
}

/** A few of a theme's colors on its ground. */
function swatch({ ground: bg, text, lamp, accent, works, asks, done, failed }: Tones): Line {
	const dots = [accent, works, asks, done, failed].map((ink) => run("● ", ink, { bg }));
	return [run(" ◆ ", lamp, { bg }), run("Castro  ", text, { bg }), ...dots];
}

export class ThemesView implements Component {
	readonly #options: ThemesViewOptions;
	readonly #sheet = new Sheet();
	#at: number;
	#scroll = 0;

	constructor(options: ThemesViewOptions) {
		this.#options = options;
		this.#at = Math.max(
			0,
			options.choices.findIndex(({ id }) => id === options.worn),
		);
	}

	invalidate(): void {}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key));
	}

	handleInput(data: string): void {
		const { choices, done } = this.#options;
		const typed = decodePrintableKey(data) ?? data;
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c") || typed === "q") done(undefined);
		else if (matchesKey(data, "enter")) done(choices[this.#at]?.id);
		else if (matchesKey(data, "up") || typed === "k") this.#go(this.#at - 1);
		else if (matchesKey(data, "down") || typed === "j") this.#go(this.#at + 1);
	}

	#go(to: number): void {
		const { choices, tryOn, requestRender } = this.#options;
		const at = Math.max(0, Math.min(choices.length - 1, to));
		const choice = choices[at];
		if (!choice || at === this.#at) return;
		this.#at = at;
		tryOn(choice.id);
		requestRender();
	}

	render(width: number): string[] {
		const { choices, faults, height, worn } = this.#options;
		const paint = this.#options.paint();
		const { muted, faint, failed } = paint.tones;
		const longest = Math.max(...choices.map(({ name }) => visibleWidth(name)));
		const more = faults.length > 1 ? `, and ${faults.length - 1} more` : "";
		return this.#sheet.draw(
			paint,
			width,
			{
				title: "Look",
				right: paint.fg(muted, "what your terminal wears while Castro is in it"),
				keys: [
					["↑↓", "try on"],
					["↵", "keep"],
					["esc", "leave it as it was"],
				],
				said: faults[0] ? paint.fg(failed, faults[0] + more) : "",
				most: height(),
			},
			(inner, room) => {
				const { rows, scroll } = scrolled(choices, this.#at, Math.max(1, room - 2), this.#scroll);
				this.#scroll = scroll;
				const lines = rows.map((choice, index): SheetLine => {
					const at = scroll + index;
					const { id, name, about = "", tones } = choice;
					const gap = run(" ".repeat(longest - visibleWidth(name) + 3));
					const facts = paint.fg(faint, id === worn ? "as it was" : about);
					const says = [...named(paint, name, at === this.#at), gap, ...swatch(tones)];
					return { text: listRow(paint, inner, at === this.#at, says, facts), go: () => this.#go(at) };
				});
				return ["", ...lines, ""];
			},
		);
	}
}
