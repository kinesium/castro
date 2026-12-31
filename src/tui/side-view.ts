// Questions beside the conversation and their answers, as they are written (/btw): a sheet over the page, where the
// agent goes on with its work. Whatever you type next is asked on.
import {
	type Component,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { type KeyHint, Sheet } from "./hollow.ts";
import { type Line, run, toText, wrapped } from "./ink.ts";
import { shimmering } from "./light.ts";
import { Motion } from "./motion.ts";
import { fieldOf } from "./overlay-parts.ts";
import { Prose } from "./prose.ts";
import type { Paint } from "./tones.ts";

/** One question, with what was answered so far. */
interface Side {
	question: string;
	answer: string;
	isOver: boolean;
	failure?: string;
}

export interface SideViewOptions {
	/** What is asked first; without it the sheet opens with an empty field. */
	question: string;
	/** Asks the last question of a thread, and tells the answer as it is written. */
	ask: (thread: readonly Side[], onText: (text: string) => void, signal: AbortSignal) => Promise<void>;
	highlight: (code: string, lang: string | undefined) => string[];
	paint: () => Paint;
	requestRender: () => void;
	height: () => number;
	close: () => void;
}

const PAGE = 8;

export class SideView implements Component {
	readonly #options: SideViewOptions;
	readonly #sheet = new Sheet();
	readonly #motion: Motion;
	readonly #field: ReturnType<typeof fieldOf>;
	readonly #thread: Side[] = [];
	readonly #stopped = new AbortController();
	/** How many lines the sheet is scrolled up from its end. */
	#up = 0;

	constructor(options: SideViewOptions) {
		this.#options = options;
		this.#motion = new Motion(options.requestRender);
		this.#motion.rests = false;
		this.#field = fieldOf(options.paint, "what you want to know");
		this.#field.focused = true;
		if (options.question) this.#ask(options.question);
	}

	dispose(): void {
		this.#stopped.abort();
		this.#motion.dispose();
	}

	invalidate(): void {}

	get #isAnswering(): boolean {
		return this.#thread.at(-1)?.isOver === false;
	}

	#ask(question: string): void {
		const side: Side = { question, answer: "", isOver: false };
		this.#thread.push(side);
		this.#up = 0;
		const { ask, requestRender } = this.#options;
		const told = (text: string) => {
			side.answer += text;
			requestRender();
		};
		void ask(this.#thread, told, this.#stopped.signal)
			.catch((error: Error) => {
				side.failure = error.message;
			})
			.finally(() => {
				side.isOver = true;
				requestRender();
			});
	}

	handleMouse(event: TuiMouseEvent): TuiMouseEventResult | undefined {
		return this.#sheet.handleMouse(event, (key) => this.handleInput(key), "");
	}

	handleInput(data: string): void {
		if (matchesKey(data, "escape") || matchesKey(data, "ctrl+c")) this.#options.close();
		else if (matchesKey(data, "up")) this.#up++;
		else if (matchesKey(data, "down")) this.#up--;
		else if (matchesKey(data, "pageUp")) this.#up += PAGE;
		else if (matchesKey(data, "pageDown")) this.#up -= PAGE;
		else if (!matchesKey(data, "enter")) this.#field.handleInput(data);
		else if (!this.#isAnswering && this.#field.getValue().trim()) {
			this.#ask(this.#field.getValue().trim());
			this.#field.setValue("");
		}
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const { tones, mode } = paint;
		const isAnswering = this.#isAnswering;
		const keys: KeyHint[] = [
			...(isAnswering ? [] : [["↵", "ask on"] as const]),
			["esc", isAnswering ? "leave it" : "close"],
		];
		const right = paint.fg(tones.muted, "stays out of the conversation");
		return this.#sheet.draw(
			paint,
			width,
			{ title: "By the way", right, keys, most: this.#options.height() },
			(inner, room) => {
				const said = this.#thread.flatMap((side, at) => [...(at > 0 ? [""] : []), ...this.#side(side, paint, inner)]);
				const prompt = toText([run("❯ ", isAnswering ? tones.faint : tones.asks)], mode);
				const field = isAnswering
					? []
					: [
							...(said.length > 0 ? [""] : []),
							prompt + (this.#field.render(Math.max(8, inner - visibleWidth(prompt)))[0] ?? ""),
						];
				const space = Math.max(1, room - 2 - field.length);
				this.#up = Math.max(0, Math.min(this.#up, said.length - space));
				const end = said.length - this.#up;
				return ["", ...said.slice(Math.max(0, end - space), end), ...field, ""];
			},
		);
	}

	/** A question and its answer, as lines. */
	#side({ question, answer, isOver, failure }: Side, paint: Paint, width: number): string[] {
		const { tones, mode } = paint;
		const lines = (words: Line) => wrapped(words, width).map((line) => toText(line, mode));
		const asked = lines([run(question, tones.text, { bold: true })]);
		const prose = answer.trim()
			? new Prose(answer.trim(), { paint, highlight: this.#options.highlight }).lines(width)
			: [];
		if (failure) return [...asked, ...prose, ...lines([run(failure, tones.failed)])];
		if (isOver || prose.length > 0) return [...asked, ...prose];
		return [...asked, toText(shimmering("Thinking", this.#motion, tones.muted, tones.text), mode)];
	}
}
