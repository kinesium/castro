// /usage's screen (the spec's "Usage"): the limit windows of every subscription you are logged in to, whatever the
// provider, each as a meter with the share used, the time already gone in the window behind it and when it resets, with
// the plan where the provider tells it; and below them what was used lately, by day or week, and what it went to. It
// asks the providers and counts the sessions as it opens, and r asks again. It is one pi-tui component, which the agent
// shows over its transcript.

import {
	type Component,
	decodePrintableKey,
	matchesKey,
	type TuiMouseEvent,
	type TuiMouseEventResult,
} from "@earendil-works/pi-tui";
import { Sheet } from "../tui/hollow.ts";
import { type Line, run } from "../tui/ink.ts";
import { Motion } from "../tui/motion.ts";
import { twoEnds } from "../tui/overlay-parts.ts";
import { ago, resetText } from "../tui/times.ts";
import { mixed, type Paint } from "../tui/tones.ts";
import { meterLines } from "../tui/usage-meters.ts";
import { isLimited, type ProviderLimits } from "./limit-windows.ts";
import { type SpentShown, spanName, spentLines } from "./spent-lines.ts";
import type { UsageRow } from "./usage-history.ts";
import { firstDayNeeded, GROUPS, money, summarize, type UsageAccount, type UsageSummary } from "./usage-table.ts";

/** One subscription you are logged in to, with what is known of its limit windows. */
export interface UsageEntry {
	provider: string;
	/** The account's name, or the provider's, as pi shows it, for a login that is no account. */
	name: string;
	/** The provider's name as pi shows it, beside an account's name. */
	service?: string;
	limits?: ProviderLimits;
	/** Whether its usage endpoint is being asked. */
	refreshing: boolean;
	/** Why its numbers are missing or old, when they are. */
	note?: { text: string; error: boolean };
	/** Whether the session's model is on it. */
	current: boolean;
}

export interface UsageSource {
	entries(): UsageEntry[];
	/** What was used from a day on, or undefined while the sessions are counted for the first time. */
	used(since: string): readonly UsageRow[] | undefined;
	accountOf(provider: string): UsageAccount;
	/** Asks every provider for new numbers, those a minute old or all of them when forced, and counts the sessions. */
	refresh(force: boolean): void;
	/** Calls back when anything may have changed; returns how to stop. */
	watch(changed: () => void): () => void;
}

export interface UsageViewOptions {
	source: UsageSource;
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	/** How many rows the view may take. */
	height: () => number;
	/** Whether it takes all of them, however little there is to show. */
	fills?: boolean;
	/** Whether its source can ask the providers, as an agent's can. */
	asks?: boolean;
	now?: () => number;
}

const MAX_BAR = 40;

/** How many of what a sum went to a line of text names. */
const NAMED = 3;

/** What was used lately in a line, as text. */
function spentLine(summary: UsageSummary, shown: SpentShown): string {
	const { total, groups } = summary;
	const paid = total.paid > 0 ? `, ${money(total.paid)} of it paid` : "";
	const named = groups.slice(0, NAMED).map(({ name, cost }) => `${name} ${money(cost)}`);
	return `${spanName(summary, shown)}: ${money(total.cost)} at API prices${paid}${named.length > 0 ? ` (${named.join(", ")})` : ""}`;
}

/** The limit windows of each subscription and what was used lately in one line each, for where no screen can show them. */
export function usageLines(source: Pick<UsageSource, "entries" | "used" | "accountOf">, now: number): string[] {
	const shown: SpentShown = { by: "project", weeks: false, only: undefined };
	const used = source.used(firstDayNeeded(now)) ?? [];
	const spent = summarize(used, { ...shown, now, accountOf: source.accountOf });
	return [...limitLines(source.entries(), now), spentLine(spent, shown)];
}

function limitLines(entries: readonly UsageEntry[], now: number): string[] {
	if (entries.length === 0) return ["You are logged in to no subscription; /login adds one."];
	return entries.map((entry) => {
		const windows = (entry.limits?.windows ?? []).map(
			(window) =>
				`${window.label} ${Math.round(window.used)}%${window.resetsAt === undefined ? "" : ` (resets ${resetText(window.resetsAt, now)})`}`,
		);
		const about = [entry.service, entry.limits?.plan].filter(Boolean).join(", ");
		const what = windows.length > 0 ? windows.join(", ") : (entry.note?.text ?? "no numbers yet");
		return `${entry.name}${about ? ` (${about})` : ""}: ${what}`;
	});
}

export class UsageView implements Component {
	readonly #options: UsageViewOptions;
	readonly #sheet = new Sheet();
	readonly #now: () => number;
	readonly #motion: Motion;
	readonly #stopWatching: () => void;
	#entries: UsageEntry[] = [];
	#used: readonly UsageRow[] | undefined;
	#shown: SpentShown = { by: "project", weeks: false, only: undefined };
	/** What is shown summed up, until any of it changes. */
	#summary: UsageSummary | undefined;
	#scroll = 0;

	constructor(options: UsageViewOptions) {
		this.#options = options;
		this.#now = options.now ?? Date.now;
		this.#motion = new Motion(options.requestRender);
		this.#refresh();
		this.#stopWatching = options.source.watch(() => {
			this.#refresh();
			options.requestRender();
		});
		options.source.refresh(false);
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
		const { source } = this.#options;
		this.#entries = source.entries();
		this.#used = source.used(firstDayNeeded(this.#now()));
		this.#summary = undefined;
	}

	#show(change: Partial<SpentShown>): void {
		this.#shown = { ...this.#shown, ...change };
		this.#summary = undefined;
	}

	#summed(): UsageSummary {
		this.#summary ??= summarize(this.#used ?? [], {
			...this.#shown,
			now: this.#now(),
			accountOf: this.#options.source.accountOf,
		});
		return this.#summary;
	}

	/** Goes to the day or week beside the one you are on, the last at first, and past the last to all of them again. */
	#step(by: 1 | -1): void {
		const count = this.#summed().periods.length;
		const next = (this.#shown.only ?? count) + by;
		this.#show({ only: next >= count ? undefined : Math.max(0, next) });
	}

	handleInput(data: string): void {
		const typed = decodePrintableKey(data) ?? data;
		if (matchesKey(data, "escape") || typed === "q" || matchesKey(data, "ctrl+c")) {
			this.#options.close();
			return;
		}
		if (typed === "r" && this.#options.asks !== false) {
			this.#options.source.refresh(true);
			this.#refresh();
		} else if (matchesKey(data, "tab") || matchesKey(data, "shift+tab")) {
			const at = GROUPS.indexOf(this.#shown.by) + (matchesKey(data, "tab") ? 1 : GROUPS.length - 1);
			this.#show({ by: GROUPS[at % GROUPS.length] });
		} else if (typed === "w") {
			this.#show({ weeks: !this.#shown.weeks, only: undefined });
		} else if (matchesKey(data, "left") || typed === "h") {
			this.#step(-1);
		} else if (matchesKey(data, "right") || typed === "l") {
			this.#step(1);
		} else if (matchesKey(data, "up") || typed === "k") {
			this.#scroll = Math.max(0, this.#scroll - 1);
		} else if (matchesKey(data, "down") || typed === "j") {
			this.#scroll++;
		}
		this.#options.requestRender();
	}

	render(width: number): string[] {
		const paint = this.#options.paint();
		const count = this.#entries.length;
		return this.#sheet.draw(
			paint,
			width,
			{
				title: "Usage",
				right: paint.fg(paint.tones.muted, `${count} subscription${count === 1 ? "" : "s"}`),
				keys: [
					["←→", this.#shown.weeks ? "week" : "day"],
					["w", this.#shown.weeks ? "days" : "weeks"],
					["⇥", "by"],
					...(this.#options.asks === false ? [] : ([["r", "ask again"]] as const)),
					["esc", "close"],
				],
				most: this.#options.height(),
			},
			(inner, room) => {
				const body = this.#body(paint, inner, this.#now());
				this.#scroll = Math.max(0, Math.min(this.#scroll, body.length + 2 - room));
				const lines = ["", ...body, ""].slice(this.#scroll, this.#scroll + room);
				return this.#options.fills ? [...lines, ...Array<string>(room - lines.length).fill("")] : lines;
			},
		);
	}

	#body(paint: Paint, width: number, now: number): string[] {
		const { faint } = paint.tones;
		const spent = this.#used
			? spentLines(paint, this.#motion, this.#summed(), this.#shown, width)
			: [paint.fg(faint, "Counting what your sessions used…")];
		return [...this.#limits(paint, width, now), "", "", ...spent];
	}

	#limits(paint: Paint, width: number, now: number): string[] {
		const { text, soft, muted, faint, line, works, asks, failed } = paint.tones;
		if (this.#entries.length === 0) {
			return [
				paint.fg(soft, "You are logged in to no subscription."),
				paint.fg(faint, "Log in with /login, and its limit windows show here."),
			];
		}
		const labelWidth = Math.max(
			4,
			...this.#entries.flatMap((entry) => (entry.limits?.windows ?? []).map((window) => window.label.length)),
		);
		// The room the reset times take, so the bars end in one column.
		const barWidth = Math.max(8, Math.min(MAX_BAR, width - labelWidth - 4 - 5 - 13));
		const lines: string[] = [];
		for (const entry of this.#entries) {
			if (lines.length > 0) lines.push("");
			const left: Line = [
				run(entry.name, text, { bold: true }),
				run([entry.service, entry.limits?.plan].map((each) => (each ? ` · ${each}` : "")).join(""), muted),
				run(isLimited(entry.limits, now) ? "  limit reached" : "", failed),
			];
			const right: Line = [
				run(entry.current ? "this session's  " : "", asks),
				entry.refreshing
					? run("asking", mixed(line, works, 0.4 + 0.6 * this.#motion.breath()))
					: run(entry.limits?.updated ? `${ago(entry.limits.updated, now)} ago` : "", faint),
			];
			lines.push(twoEnds(paint, left, right, width));
			const windows = entry.limits?.windows ?? [];
			lines.push(
				...meterLines(paint, this.#motion, windows, now, { barWidth, resets: true, scope: entry.provider, labelWidth }),
			);
			if (entry.note) lines.push(paint.fg(entry.note.error ? failed : faint, entry.note.text));
			else if (windows.length === 0 && !entry.refreshing) lines.push(paint.fg(faint, "No numbers yet."));
		}
		return lines;
	}
}
