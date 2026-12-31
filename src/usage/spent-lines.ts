// What was used lately, as /usage draws it below the limit windows: a column for each day or week, and below them what
// they went to, by project, task, account or model, of all of them or of the one you are on.
import { cut, type Line, run, toText, width as widthOf } from "../tui/ink.ts";
import { ramp } from "../tui/light.ts";
import type { Motion } from "../tui/motion.ts";
import { twoEnds } from "../tui/overlay-parts.ts";
import { mixed, type Paint } from "../tui/tones.ts";
import {
	columnCells,
	columnLabels,
	dayName,
	GROUPS,
	money,
	type UsageGroup,
	type UsageSummary,
} from "./usage-table.ts";

const HEIGHT = 5;
/** How wide a column is at most, with the gap after it. */
const WIDEST = 8;
const MOST_GROUPS = 8;
const WIDEST_NAME = 32;
const GLIDES_MS = 500;

export interface SpentShown {
	by: UsageGroup;
	weeks: boolean;
	/** The period you are on, from 0; none for all of them. */
	only: number | undefined;
}

/** What the sums are of, as "Last 14 days" or "Week of 21 Dec". */
export function spanName({ periods }: UsageSummary, { weeks, only }: SpentShown): string {
	const one = only === undefined ? undefined : periods[only];
	if (one) return weeks ? `Week of ${dayName(one.from)}` : dayName(one.from);
	return `Last ${periods.length} ${weeks ? "weeks" : "days"}`;
}

export function spentLines(
	paint: Paint,
	motion: Motion,
	summary: UsageSummary,
	shown: SpentShown,
	width: number,
): string[] {
	const { tones, mode } = paint;
	const { text, soft, muted, faint, line, works, accent, asks } = tones;
	const { periods, total, groups } = summary;
	const draw = (one: Line) => toText(cut(one, width), mode);
	const paid: Line = total.paid > 0 ? [run(`${money(total.paid)} paid  `, asks)] : [];
	const lines = [
		twoEnds(
			paint,
			[run(spanName(summary, shown), text, { bold: true })],
			[...paid, run(money(total.cost), text), run(" at API prices", muted)],
			width,
		),
		"",
	];

	const cells = Math.max(2, Math.min(WIDEST, Math.floor(width / periods.length)));
	const values = periods.map(({ cost }, index) => motion.glide(`column:${index}`, cost, GLIDES_MS, 0));
	const colorOf = (index: number) => {
		if (shown.only !== undefined) return index === shown.only ? accent : mixed(line, works, 0.35);
		return index === periods.length - 1 ? works : mixed(line, works, 0.6);
	};
	for (const row of columnCells(values, HEIGHT)) {
		lines.push(draw(row.map((cell, index) => run(`${cell.repeat(cells - 1)} `, colorOf(index)))));
	}
	const labels = columnLabels(periods, cells);
	const on = shown.only === undefined ? -1 : shown.only * cells;
	lines.push(
		draw([
			run(labels.days.slice(0, Math.max(0, on)), faint),
			run(on < 0 ? "" : labels.days.slice(on, on + cells), text),
			run(labels.days.slice(on < 0 ? 0 : on + cells), faint),
		]),
		draw([run(labels.months, faint)]),
		"",
		draw(
			GROUPS.flatMap((group, index) => [
				run(index === 0 ? "By " : "   ", faint),
				run(group, group === shown.by ? text : faint, group === shown.by ? { bold: true } : {}),
			]),
		),
	);

	if (groups.length === 0) return [...lines, draw([run("Nothing was used.", faint)])];
	const listed = groups.slice(0, MOST_GROUPS);
	const names = Math.min(
		WIDEST_NAME,
		Math.floor(width / 3),
		Math.max(...listed.map(({ name }) => widthOf([run(name)]))),
	);
	const costs = Math.max(...listed.map(({ cost }) => money(cost).length));
	const room = Math.max(4, width - names - costs - 9);
	const most = Math.max(...listed.map(({ cost }) => cost), Number.MIN_VALUE);
	const lit = ramp(mixed(line, works, 0.45), works);
	listed.forEach(({ name, cost, paid: ofKeys }, index) => {
		const share = motion.glide(`group:${index}`, cost / most, GLIDES_MS, 0);
		const bar = "━".repeat(Math.max(1, Math.round(share * room)));
		const part = total.cost > 0 ? `${Math.round((100 * cost) / total.cost)}%` : "";
		const known = cut([run(name, index === 0 ? text : soft)], names);
		lines.push(
			draw([
				...known,
				run(" ".repeat(names - widthOf(known) + 2)),
				run(bar.padEnd(room), lit(share)),
				run(` ${money(cost).padStart(costs)}`, ofKeys > 0 ? asks : text),
				run(` ${part.padStart(4)}`, faint),
			]),
		);
	});
	const rest = groups.slice(MOST_GROUPS);
	if (rest.length > 0) {
		const sum = rest.reduce((all, { cost }) => all + cost, 0);
		lines.push(draw([run(`and ${rest.length} more, ${money(sum)}`, faint)]));
	}
	return lines;
}
