// The terminal wears Castro's theme while a full screen of Castro's is on it (ADR-0034): it is asked to take the theme's
// colors as its own, and what draws goes on asking it for them, so one that cannot take them keeps the look it has.
// Casterm and Booster wear a theme of their own, which Castro follows. Before Castro leaves the screen, for good or for
// your editor, the terminal has its own colors back, so what stays in its scrollback then is written in those.
import { type Color, colorToHex, rgbColor, type TerminalColors, TuiMainScreen } from "@earendil-works/pi-tui";
import { readSettings } from "../settings.ts";
import { colorsOf, giveTheme, isWornBy, knownThemes, type Theme, themeWornBy } from "./themes.ts";

/** In the settings, for a terminal that keeps its own colors. */
export const TERMINALS_OWN = "terminal";
/** What a terminal wears where the settings name nothing and it has none of the themes itself. */
const USUAL = "ember";
/** Terminals that wear one of the shared themes by themselves. */
const WEAR_THEIR_OWN = ["casterm", "booster"];
/** The colors a terminal had, for the Castro that this one restarts as, which finds the terminal in Castro's. */
const BEFORE = "CASTRO_TERMINAL_COLORS";
/** How long the terminal has to answer. */
const ANSWERS_MS = 200;

export const followsTerminal = (): boolean =>
	WEAR_THEIR_OWN.includes(process.env.TERM_PROGRAM ?? "") && !process.env.TMUX;

const osc = (what: string) => `\x1b]${what}\x1b\\`;

/** What has a terminal take colors for its text, its ground, its cursor and its palette. */
function takesOn(text: Color, ground: Color, cursor: Color | undefined, palette: readonly Color[]): string {
	const colors = palette.map((color, at) => `${at};${colorToHex(color)}`).join(";");
	return [
		`10;${colorToHex(text)}`,
		`11;${colorToHex(ground)}`,
		...(cursor ? [`12;${colorToHex(cursor)}`] : []),
		...(colors ? [`4;${colors}`] : []),
	]
		.map(osc)
		.join("");
}

export const wears = ({ colors, terminal }: Theme): string =>
	takesOn(colors.ink, colors["paper-deep"], colors.accent, terminal);

/** What gives a terminal its own colors back: those it told, for one that cannot go back by itself, and then its own. */
export function takesOff({ foreground, background, palette = [] }: TerminalColors = {}): string {
	const rgb = ({ r, g, b }: { r: number; g: number; b: number }) => rgbColor(r, g, b);
	const told = foreground && background ? takesOn(rgb(foreground), rgb(background), undefined, palette.map(rgb)) : "";
	return told + ["104", "110", "111", "112"].map(osc).join("");
}

interface Asking {
	timeoutMs: number;
	/** Is told what the terminal says once the time is over. */
	onLateReply?: (colors: TerminalColors) => void;
}
type Ask = (options: Asking) => Promise<TerminalColors>;
type Answer = (told: TerminalColors) => TerminalColors | Promise<TerminalColors>;

/** A terminal that may be had to wear a theme, and what is known of its colors. */
export class Wearer {
	readonly #write: (data: string) => void;
	readonly #wanted: (own: TerminalColors) => Theme | undefined;
	/** The colors it has by itself, once it told them. */
	#own: TerminalColors | undefined;
	/** Whether it has colors of a theme, and which one, unless a Castro before this one had it take them. */
	#isOn: boolean;
	#worn: Theme | undefined;
	/** Whether it takes colors, once it was asked to. */
	#takes: boolean | undefined;
	/** How often its colors were changed, by which what it told before a change is known as old. */
	#changes = 0;

	/** `own` is what its colors were, where the Castro before this one left it in a theme. */
	constructor(write: (data: string) => void, wanted: (own: TerminalColors) => Theme | undefined, own?: TerminalColors) {
		this.#write = write;
		this.#wanted = wanted;
		this.#own = own;
		this.#isOn = own !== undefined;
	}

	/** The colors it has now, as far as it told. */
	get colors(): TerminalColors | undefined {
		return this.#worn ? colorsOf(this.#worn) : this.#own;
	}

	/** The theme it wears, unless it has its own colors. */
	get worn(): Theme | undefined {
		return this.#worn;
	}

	/** Its own colors while it has a theme's. */
	get covered(): TerminalColors | undefined {
		return this.#isOn ? this.#own : undefined;
	}

	/** Whether it keeps its own colors whatever it is asked. */
	get isFixed(): boolean {
		return this.#takes === false;
	}

	/** Asks it for its colors, has it wear what it is to wear, and answers with those it has then. Where what is drawn
	 * stays in its scrollback, it has its own. */
	ask(query: Ask, { timeoutMs, onLateReply }: Asking, isFull: boolean): Promise<TerminalColors> {
		const asked = async (answer: Answer): Promise<TerminalColors> => {
			const began = this.#changes;
			const answered = async (told: TerminalColors) => {
				const isAnswer = told.foreground !== undefined && told.background !== undefined;
				return isAnswer && began === this.#changes ? answer(told) : (this.colors ?? told);
			};
			const late = (told: TerminalColors) => void answered(told).then(onLateReply);
			return answered(await query({ timeoutMs, onLateReply: late }));
		};
		const dressed: Answer = (told) => {
			const own = this.#learn(told);
			const theme = isFull && !this.isFixed ? this.#wanted(own) : undefined;
			if (!theme || isWornBy(theme, own)) {
				this.undress();
				return own;
			}
			if (isWornBy(theme, told)) this.#takes = true;
			this.#put(theme, told);
			if (this.#takes) return colorsOf(theme);
			// The first time it is asked whether it took them.
			return asked((again) => {
				this.#takes = isWornBy(theme, again);
				if (!this.#takes) this.undress();
				return this.colors ?? again;
			});
		};
		return asked((told) => {
			if (this.#own || !themeWornBy(told)) return dressed(told);
			// A theme it has already is its own, as that of a Casterm you came from over ssh, or what a Castro that was
			// killed left on it. Given its own colors back, it tells which.
			this.#change(takesOff());
			return asked(dressed);
		});
	}

	/** Has it wear what it is to wear, if that is known to work without asking it; says whether it is. */
	dress(): boolean {
		if (this.isFixed) return true;
		if (!this.#own || !this.#takes) return false;
		const theme = this.#wanted(this.#own);
		if (theme && !isWornBy(theme, this.#own)) this.#put(theme, this.colors);
		else this.undress();
		return true;
	}

	/** Gives it its own colors back. */
	undress(): void {
		if (!this.#isOn) return;
		this.#isOn = false;
		this.#worn = undefined;
		this.#change(takesOff(this.#own));
	}

	/** Its own colors, as it tells them, or as it did before it had a theme's. */
	#learn(told: TerminalColors): TerminalColors {
		const isCovered = this.#isOn && (!this.#worn || isWornBy(this.#worn, told));
		if (this.#own && isCovered) return this.#own;
		// It may have changed them by itself, as some do in the evening.
		this.#isOn = false;
		this.#worn = undefined;
		this.#own = told;
		return told;
	}

	#put(theme: Theme, has: TerminalColors | undefined): void {
		this.#isOn = true;
		this.#worn = theme;
		if (!has || !isWornBy(theme, has)) this.#change(wears(theme));
	}

	#change(sequences: string): void {
		this.#changes++;
		this.#write(sequences);
	}
}

/** The theme by a name, or what is wrong where none has it. */
export function themeCalled(name: string): { theme?: Theme; problem?: string } {
	const { all, faults } = knownThemes();
	const theme = all.find(({ id }) => id === name);
	if (theme) return { theme };
	const problem = faults.find((fault) => fault.includes(name)) ?? `there is no theme called ${name}`;
	return { problem };
}

/** What is wrong with the theme your settings name, where the terminal has none of its own. */
export function themeProblem(name = readSettings().settings.look.theme): string | undefined {
	if (name === undefined || name === TERMINALS_OWN || followsTerminal()) return undefined;
	const { problem } = themeCalled(name);
	return problem && `look.theme: ${problem}`;
}

interface Screen {
	start(): void;
	stop(options?: { preserveScreen?: boolean }): void;
	queryTerminalColors: Ask;
}

let wearer: Wearer | undefined;
/** Castro's full screen, while it is on the terminal. */
let shown: Screen | undefined;
/** The colors the terminal has, as far as it told. */
let now: TerminalColors | undefined;
/** The theme you look at, before you keep one. */
let tried: string | undefined;
let isKept = false;
/** Whether what draws has colors of its own that were not made for a theme's ground. */
let hasOtherColors = () => false;
const listeners = new Set<(colors: TerminalColors) => void>();

/** The colors the terminal has now, once a screen asked for them. */
export const terminalColors = (): TerminalColors | undefined => now;

/** The colors the terminal has by itself, whatever it wears now. */
export const ownColors = (): TerminalColors => wearer?.covered ?? now ?? {};

/** Calls back as Castro changes the terminal's colors, before anything more is drawn. */
export function onTerminalColors(listener: (colors: TerminalColors) => void): void {
	listeners.add(listener);
}

/** The theme the terminal is to wear: the one you look at, or what the settings name, or else the one it has itself. */
function wanted(own: TerminalColors): Theme | undefined {
	if (hasOtherColors()) return undefined;
	const name = tried ?? readSettings().settings.look.theme;
	if (name === TERMINALS_OWN) return undefined;
	const named = name === undefined ? undefined : themeCalled(name).theme;
	return named ?? themeWornBy(own) ?? themeCalled(USUAL).theme;
}

/** Whether the terminal keeps its own colors, whatever theme it is asked to wear. */
export const keepsItsColors = (): boolean => wearer?.isFixed === true;

/** Has the terminal wear the theme by a name while you look at it, or again what the settings say. */
export function tryOn(name: string | undefined): void {
	tried = name;
	refresh();
}

/** Leaves the theme on the terminal as this Castro ends, for the one that takes its place in an environment, which then
 * tells it what the terminal's own colors are. */
export function keepWearing({ [BEFORE]: _, ...env }: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const own = wearer?.covered;
	if (!own) return env;
	isKept = true;
	return { ...env, [BEFORE]: JSON.stringify(own) };
}

/** Gives the terminal its own colors after all, as nothing took this Castro's place. */
export function wearNoMore(): void {
	isKept = false;
	undress();
}

/** Has every screen of Castro's know the terminal's colors, and the full ones have it wear the theme, unless what draws
 * there `hasOwn` colors. */
export function dressTerminal(hasOwn = () => false): void {
	hasOtherColors = hasOwn;
	const screen = Object.getPrototypeOf(TuiMainScreen.prototype) as Screen;
	const { start, stop, queryTerminalColors } = screen;
	const isFull = (one: Screen) => !(one instanceof TuiMainScreen);
	const own = colorsBefore();
	if (!followsTerminal()) wearer = new Wearer((data) => process.stdout.write(data), wanted, own);
	screen.queryTerminalColors = async function ({ timeoutMs, onLateReply }) {
		const ask: Ask = (options) => queryTerminalColors.call(this, options);
		const asking = { timeoutMs, onLateReply: (colors: TerminalColors) => onLateReply?.(note(colors)) };
		return note(await (wearer ? wearer.ask(ask, asking, isFull(this)) : ask(asking)));
	};
	if (!wearer) return;
	screen.start = function () {
		start.call(this);
		if (!isFull(this)) return;
		shown = this;
		// Whoever starts the first one asks for them itself.
		if (now) refresh();
	};
	screen.stop = function (options) {
		if (shown === this) {
			shown = undefined;
			undress();
		}
		stop.call(this, options);
	};
	// Whatever ends Castro without stopping its screen first.
	process.on("exit", undress);
}

function refresh(): void {
	if (!wearer || !shown) return;
	if (wearer.dress()) changed(wearer.colors);
	else void shown.queryTerminalColors({ timeoutMs: ANSWERS_MS, onLateReply: changed }).then(changed);
}

function undress(): void {
	if (isKept || !wearer?.covered) return;
	wearer.undress();
	changed(wearer.colors);
}

function changed(colors: TerminalColors | undefined): void {
	if (!colors) return;
	note(colors);
	for (const listener of listeners) listener(colors);
}

function note(colors: TerminalColors): TerminalColors {
	now = colors;
	giveTheme(wearer?.worn);
	return colors;
}

/** What the terminal's own colors are, where the Castro before this one left it in a theme. */
function colorsBefore(): TerminalColors | undefined {
	const told = process.env[BEFORE];
	// It is nothing to the programs the agent runs.
	delete process.env[BEFORE];
	try {
		return JSON.parse(told ?? "") as TerminalColors;
	} catch {
		return undefined;
	}
}
