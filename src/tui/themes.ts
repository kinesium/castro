// The themes Castro shares with Casterm and Booster (ADR-0034): the six that ship, which are Booster's files word for word,
// and your own, in the same form. A file names only what it changes of the theme it is `from`. Castro draws in a terminal,
// so of a theme it has the colors of the well, of the terminal and of code; those of the glass are the window's.
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type Color, colorToRgb, type TerminalColors } from "@earendil-works/pi-tui";
import { cssColor } from "./css-color.ts";
import agentLight from "./themes/agent-light.json" with { type: "json" };
import deepWater from "./themes/deep-water.json" with { type: "json" };
import ember from "./themes/ember.json" with { type: "json" };
import frost from "./themes/frost.json" with { type: "json" };
import plum from "./themes/plum.json" with { type: "json" };
import smoke from "./themes/smoke.json" with { type: "json" };

/** The one that names every color, at which every chain ends. */
const BASE = "deep-water";
/** The one over whose glass sparks rise, where the others have water. */
const EMBERS = "ember";
/** Those Booster had before these. A theme that changes one of them changes BASE now. */
const ENDED = ["tosak-dark", "tosak-dusk", "tosak-contrast"];

/** Those that ship, in the order they are shown in. */
const PRESETS: Record<string, unknown> = {
	[EMBERS]: ember,
	[BASE]: deepWater,
	"agent-light": agentLight,
	smoke,
	plum,
	frost,
};

/** The colors of the well and of what lies in it, by what each is for. */
const ROLES = [
	"paper-deep",
	"paper-3",
	"ink",
	"ink-2",
	"muted",
	"faint",
	"rule",
	"accent",
	"working",
	"waiting",
	"ok",
	"stop",
	"unsaved",
	"git-modified",
] as const;
const SYNTAX = ["keyword", "string", "func", "type", "comment", "number"] as const;

/** The terminal's colors in the order programs count them, and the role each has where a theme does not name it. */
const ANSI: [name: string, role: Role][] = [
	["black", "paper-3"],
	["red", "stop"],
	["green", "ok"],
	["yellow", "waiting"],
	["blue", "git-modified"],
	["magenta", "unsaved"],
	["cyan", "working"],
	["white", "ink-2"],
	["brightBlack", "faint"],
	["brightRed", "stop"],
	["brightGreen", "ok"],
	["brightYellow", "waiting"],
	["brightBlue", "git-modified"],
	["brightMagenta", "unsaved"],
	["brightCyan", "working"],
	["brightWhite", "ink"],
];

type Role = (typeof ROLES)[number];
export type SyntaxColors = Record<(typeof SYNTAX)[number], Color>;

export interface Theme {
	/** Its file's name without `.json`, by which the settings name it. */
	id: string;
	name: string;
	isOwn: boolean;
	colors: Record<Role, Color>;
	terminal: Color[];
	syntax: SyntaxColors;
	/** What moves behind it: sparks over embers, or the light of water. */
	air: "embers" | "water";
}

interface File {
	name?: unknown;
	from?: unknown;
	[part: string]: unknown;
}

/** Where themes of your own are: Castro's folder, and those of the two that have the same themes. */
export function themeFolders(home = homedir()): string[] {
	const casterm = process.env.CASTERM_SOCKET ? dirname(process.env.CASTERM_SOCKET) : join(home, ".casterm");
	const config = process.env.XDG_CONFIG_HOME ?? join(home, ".config");
	return [join(home, ".castro"), casterm, join(config, "booster")].map((folder) => join(folder, "themes"));
}

export interface Themes {
	all: Theme[];
	/** What is wrong with files that are none. */
	faults: string[];
}

/** The themes there are, those that ship first. Of two files with one name the one in the first folder counts. */
export function readThemes(folders: readonly string[] = themeFolders()): Themes {
	const own = new Map<string, File>();
	const faults: string[] = [];
	for (const folder of folders) {
		let names: string[] = [];
		try {
			names = readdirSync(folder);
		} catch {}
		for (const name of names.sort()) {
			const id = basename(name, ".json");
			if (!name.endsWith(".json") || name.startsWith(".") || own.has(id)) continue;
			if (id in PRESETS) {
				faults.push(`${join(folder, name)}: a theme that ships has this name, so give the file another`);
				continue;
			}
			try {
				own.set(id, JSON.parse(readFileSync(join(folder, name), "utf8")) as File);
			} catch (error) {
				faults.push(`${join(folder, name)}: ${(error as Error).message}`);
			}
		}
	}
	const resolved = (id: string): Theme[] => {
		try {
			return [resolve(id, own)];
		} catch (error) {
			faults.push(`the theme ${id}: ${(error as Error).message}`);
			return [];
		}
	};
	const yours = [...own.keys()].flatMap(resolved).sort((one, other) => one.name.localeCompare(other.name));
	return { all: [...Object.keys(PRESETS).flatMap(resolved), ...yours], faults };
}

/** A theme with the colors of its whole chain. */
function resolve(id: string, own: ReadonlyMap<string, File>): Theme {
	const chain: File[] = [];
	const names: string[] = [];
	for (let at = id; ; ) {
		if (names.includes(at)) throw new Error(`it goes round to ${at}`);
		names.push(at);
		const isEnded = !own.has(at) && ENDED.includes(at);
		const file = own.get(at) ?? (PRESETS[isEnded ? BASE : at] as File | undefined);
		if (!file || typeof file !== "object") throw new Error(`it is from ${at}, which is no theme`);
		chain.push(file);
		if (isEnded || (at === BASE && !own.has(at))) break;
		at = typeof file.from === "string" ? file.from : BASE;
	}
	const named = (part: string, name: string): Color | undefined => {
		for (const file of chain) {
			const css = (file[part] as Record<string, unknown> | undefined)?.[name];
			if (css === undefined) continue;
			const color = typeof css === "string" ? cssColor(css) : undefined;
			if (!color) throw new Error(`${part}.${name} is no color: ${JSON.stringify(css)}`);
			return color;
		}
		return undefined;
	};
	const whole = <Name extends string>(part: string, all: readonly Name[]) =>
		Object.fromEntries(
			all.map((name) => {
				const color = named(part, name);
				if (!color) throw new Error(`it lacks ${part}.${name}`);
				return [name, color];
			}),
		) as Record<Name, Color>;
	const colors = whole("colors", ROLES);
	return {
		id,
		name: typeof chain[0]?.name === "string" ? chain[0].name : id,
		isOwn: own.has(id),
		colors,
		terminal: ANSI.map(([name, role]) => named("terminal", name) ?? colors[role]),
		syntax: whole("syntax", SYNTAX),
		air: names.includes(EMBERS) ? "embers" : "water",
	};
}

let known: Themes | undefined;

/** The themes there are, as they were read first; `again` reads them anew. */
export function knownThemes(again = false): Themes {
	if (!known || again) known = readThemes();
	return known;
}

type Told = Required<TerminalColors>;

/** What a terminal that wears a theme tells of its colors. */
export const colorsOf = ({ colors, terminal }: Theme): Told => ({
	foreground: colorToRgb(colors.ink),
	background: colorToRgb(colors["paper-deep"]),
	palette: terminal.map(colorToRgb),
});

/** Whether the colors a terminal told are a theme's. */
export function isWornBy(theme: Theme, { foreground, background, palette = [] }: TerminalColors): boolean {
	const wanted = colorsOf(theme);
	const isSame = (one: Told["foreground"], told: Told["foreground"] | undefined) =>
		// A terminal may count a color in 16 bits and round it on its way back.
		told !== undefined && Math.max(...(["r", "g", "b"] as const).map((part) => Math.abs(one[part] - told[part]))) <= 1;
	return (
		isSame(wanted.foreground, foreground) &&
		isSame(wanted.background, background) &&
		wanted.palette.every((color, at) => isSame(color, palette[at]))
	);
}

/** The theme Castro had the terminal wear. */
let given: Theme | undefined;

export function giveTheme(theme: Theme | undefined): void {
	given = theme;
}

/** The theme a terminal wears, which is known from its colors alone, as Casterm and Booster have it wear one too. Of
 * those with the same colors it is the one Castro gave it, or the first. */
export function themeWornBy(told: TerminalColors, themes = knownThemes().all): Theme | undefined {
	if (given && isWornBy(given, told)) return given;
	return themes.find((theme) => isWornBy(theme, told));
}
