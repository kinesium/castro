import type { TerminalColors } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { colorsOf, readThemes, type Theme, themeWornBy } from "./themes.ts";
import { takesOff, Wearer, wears } from "./wearing.ts";

const { all } = readThemes([]);
const theme = (id: string) => all.find((each) => each.id === id) as Theme;
const [ember, plum] = [theme("ember"), theme("plum")];

const plain = (ground: number): TerminalColors => ({
	foreground: { r: 90, g: 90, b: 90 },
	background: { r: ground, g: ground, b: ground },
	palette: Array.from({ length: 16 }, (_, at) => ({ r: at, g: at, b: at })),
});
const [LIGHT, DARK] = [plain(255), plain(20)];

/** A terminal with colors of its own, which takes others if it can. */
class Terminal {
	own: TerminalColors;
	colors: TerminalColors;
	takes = true;
	/** Whether what it says comes too late. */
	isSlow = false;
	written = 0;

	constructor(own: TerminalColors, has = own) {
		this.own = own;
		this.colors = has;
	}

	readonly write = (data: string) => {
		this.written++;
		if (!this.takes) return;
		const put = all.find((each) => wears(each) === data);
		if (put) this.colors = colorsOf(put);
		else if (data.endsWith(takesOff())) this.colors = this.own;
		else throw new Error(`not understood: ${JSON.stringify(data)}`);
	};

	readonly ask = async ({ onLateReply }: { onLateReply?: (colors: TerminalColors) => void }) => {
		const told = this.colors;
		if (!this.isSlow) return told;
		setTimeout(() => onLateReply?.(told));
		return {};
	};
}

const asks = (wearer: Wearer, terminal: Terminal, isFull = true) => wearer.ask(terminal.ask, { timeoutMs: 1 }, isFull);

describe("a terminal that wears a theme", () => {
	it("is asked in the sequences terminals have for it", () => {
		expect(wears(ember).replaceAll("\x1b", "~")).toMatch(
			/^~\]10;#f9f4f2~\\~\]11;#150c09~\\~\]12;#ffc9b4~\\~\]4;0;#382722;1;#ff958d;/,
		);
		const back = takesOff({ foreground: { r: 1, g: 2, b: 3 }, background: { r: 255, g: 255, b: 255 }, palette: [] });
		expect(back).toBe(`\x1b]10;#010203\x1b\\\x1b]11;#ffffff\x1b\\${takesOff()}`);
		expect(takesOff()).toBe("\x1b]104\x1b\\\x1b]110\x1b\\\x1b]111\x1b\\\x1b]112\x1b\\");
	});

	it("has it as Castro draws, and its own colors whenever it does not", async () => {
		const terminal = new Terminal(LIGHT);
		let wanted: Theme | undefined = ember;
		const wearer = new Wearer(terminal.write, () => wanted);
		expect(await asks(wearer, terminal)).toEqual(colorsOf(ember));
		expect(terminal.colors).toEqual(colorsOf(ember));
		await asks(wearer, terminal);
		expect(terminal.written).toBe(1);
		wearer.undress();
		expect([terminal.colors, wearer.colors]).toEqual([LIGHT, LIGHT]);

		// From here on it is known to work, so nothing is asked.
		expect(wearer.dress()).toBe(true);
		expect(terminal.colors).toEqual(colorsOf(ember));
		wanted = plum;
		wearer.dress();
		expect(terminal.colors).toEqual(colorsOf(plum));
		wanted = undefined;
		wearer.dress();
		expect([terminal.colors, wearer.colors]).toEqual([LIGHT, LIGHT]);
	});

	it("keeps its own where what is drawn stays in its scrollback", async () => {
		const terminal = new Terminal(LIGHT);
		const wearer = new Wearer(terminal.write, () => ember);
		expect(await asks(wearer, terminal, false)).toEqual(LIGHT);
		expect(terminal.written).toBe(0);
		await asks(wearer, terminal);
		expect(await asks(wearer, terminal, false)).toEqual(LIGHT);
		expect(terminal.colors).toEqual(LIGHT);
	});

	it("is left alone once it is known to take none", async () => {
		const terminal = new Terminal(DARK);
		terminal.takes = false;
		const wearer = new Wearer(terminal.write, () => ember);
		expect(await asks(wearer, terminal)).toEqual(DARK);
		const { written } = terminal;
		expect([await asks(wearer, terminal), wearer.dress(), wearer.isFixed]).toEqual([DARK, true, true]);
		wearer.undress();
		expect(terminal.written).toBe(written);
	});

	it("is told of also where it answers late", async () => {
		const terminal = new Terminal(LIGHT);
		terminal.isSlow = true;
		const wearer = new Wearer(terminal.write, () => ember);
		const told: TerminalColors[] = [];
		expect(await wearer.ask(terminal.ask, { timeoutMs: 1, onLateReply: (colors) => told.push(colors) }, true)).toEqual(
			{},
		);
		await expect.poll(() => told.length).toBe(2);
		expect(told).toEqual([colorsOf(ember), colorsOf(ember)]);
		wearer.undress();
		expect(terminal.colors).toEqual(LIGHT);
	});

	it("goes on in it as Castro restarts, whatever it is to wear then", async () => {
		for (const wanted of [ember, plum]) {
			const terminal = new Terminal(LIGHT, colorsOf(ember));
			const wearer = new Wearer(terminal.write, () => wanted, LIGHT);
			expect(await asks(wearer, terminal)).toEqual(colorsOf(wanted));
			expect(terminal.written).toBe(wanted === ember ? 0 : 1);
			wearer.undress();
			expect(terminal.colors).toEqual(LIGHT);
		}
		const terminal = new Terminal(LIGHT, colorsOf(ember));
		expect(await asks(new Wearer(terminal.write, () => undefined, LIGHT), terminal)).toEqual(LIGHT);
	});

	it("is told from one that has a theme itself, though a Castro that was killed left one on it", async () => {
		const usual = (own: TerminalColors) => themeWornBy(own, all) ?? ember;
		const left = new Terminal(LIGHT, colorsOf(plum));
		const wearer = new Wearer(left.write, usual);
		expect(await asks(wearer, left)).toEqual(colorsOf(ember));
		wearer.undress();
		expect(left.colors).toEqual(LIGHT);

		const itself = new Terminal(colorsOf(plum));
		expect(await asks(new Wearer(itself.write, usual), itself)).toEqual(colorsOf(plum));
	});

	it("gets back what it changed to by itself meanwhile", async () => {
		const terminal = new Terminal(LIGHT);
		const wearer = new Wearer(terminal.write, () => ember);
		await asks(wearer, terminal);
		terminal.own = DARK;
		terminal.colors = DARK;
		expect(await asks(wearer, terminal)).toEqual(colorsOf(ember));
		wearer.undress();
		expect([terminal.colors, wearer.colors]).toEqual([DARK, DARK]);
	});

	it("is not misread where it answered before it changed", async () => {
		const terminal = new Terminal(LIGHT);
		let wanted = ember;
		const wearer = new Wearer(terminal.write, () => wanted);
		await asks(wearer, terminal);
		const asked = asks(wearer, terminal);
		wanted = plum;
		wearer.dress();
		expect(await asked).toEqual(colorsOf(plum));
		wearer.undress();
		expect(terminal.colors).toEqual(LIGHT);
	});
});
