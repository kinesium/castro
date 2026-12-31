// The usage history summed up to be looked at: a column for each of the last days or weeks, and what the most went to,
// by project, task, account or model.
import { projectLabel } from "../workspace.ts";
import { dayOf, type UsageRow } from "./usage-history.ts";

export const GROUPS = ["project", "task", "account", "model"] as const;
export type UsageGroup = (typeof GROUPS)[number];

const DAYS = 14;
const WEEKS = 12;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** An account as the usage history shows it. */
export interface UsageAccount {
	name: string;
	/** The provider it is at, by pi's id, as anthropic. */
	service: string;
	/** Whether what it uses is paid by the token, as with an API key, rather than by a subscription. */
	isPaid: boolean;
}

export interface Sum {
	/** In dollars at the providers' prices for their APIs. */
	cost: number;
	/** How much of that was really paid so, by accounts with an API key. */
	paid: number;
	requests: number;
	/** The tokens models wrote. */
	output: number;
}

/** A day, or a week from its Monday on. */
export interface Period extends Sum {
	from: Date;
}

export interface NamedSum extends Sum {
	name: string;
}

export interface UsageSummary {
	periods: Period[];
	/** The last days or weeks together, or the one chosen. */
	total: Sum;
	/** What `total` went to, the costliest first. */
	groups: NamedSum[];
}

export interface SummaryOptions {
	by: UsageGroup;
	weeks: boolean;
	now: number;
	/** One of the periods, from 0, to look at alone. */
	only?: number | undefined;
	accountOf: (provider: string) => UsageAccount;
}

const nothing = (): Sum => ({ cost: 0, paid: 0, requests: 0, output: 0 });

/** The first moment of each period, the oldest first. Counted in days of the calendar, as some have 23 hours. */
function periodsUntil(now: number, weeks: boolean): Date[] {
	const today = new Date(now);
	const back = weeks ? (today.getDay() + 6) % 7 : 0;
	return Array.from({ length: weeks ? WEEKS : DAYS }, (_, index, count = weeks ? WEEKS : DAYS) => {
		const ago = (count - 1 - index) * (weeks ? 7 : 1) + back;
		return new Date(today.getFullYear(), today.getMonth(), today.getDate() - ago);
	});
}

/** The first day that a summary may need, whichever way it is asked for. */
export function firstDayNeeded(now: number): string {
	return dayOf(periodsUntil(now, true)[0] as Date);
}

export function summarize(
	rows: readonly UsageRow[],
	{ by, weeks, now, only, accountOf }: SummaryOptions,
): UsageSummary {
	const starts = periodsUntil(now, weeks);
	const days = starts.map(dayOf);
	const periods = starts.map((from): Period => ({ from, ...nothing() }));
	const total = nothing();
	const groups = new Map<string, NamedSum>();
	for (const row of rows) {
		// The last one that begins by its day.
		const at = days.findLastIndex((day) => day <= row.day);
		const period = periods[at];
		if (!period) continue;
		const account = accountOf(row.provider);
		const names: Record<UsageGroup, string> = {
			project: row.project ? projectLabel(row.project) : "no project",
			task: row.task ?? "no task",
			account: account.name,
			model: row.model,
		};
		const name = names[by];
		const group = groups.get(name) ?? { name, ...nothing() };
		groups.set(name, group);
		for (const sum of only === undefined || only === at ? [period, total, group] : [period]) {
			sum.cost += row.cost;
			sum.paid += account.isPaid ? row.cost : 0;
			sum.requests += row.requests;
			sum.output += row.output;
		}
	}
	const used = [...groups.values()].filter(({ requests }) => requests > 0);
	return { periods, total, groups: used.sort((a, b) => b.cost - a.cost || b.output - a.output) };
}

/** As $4,204, $42.10, or less than a cent. */
export function money(dollars: number): string {
	if (dollars > 0 && dollars < 0.01) return "<$0.01";
	const digits = dollars >= 1000 ? 0 : 2;
	const [whole = "", cents] = dollars.toFixed(digits).split(".");
	return `$${whole.replace(/\B(?=(\d{3})+$)/g, ",")}${cents ? `.${cents}` : ""}`;
}

/** As 24 Dec. */
export function dayName(date: Date): string {
	return `${date.getDate()} ${MONTHS[date.getMonth()]}`;
}

const EIGHTHS = [" ", "▁", "▂", "▃", "▄", "▅", "▆", "▇", "█"];

/** Columns as high as their values, as rows of cells from the top; a value that is not nothing shows. */
export function columnCells(values: readonly number[], height: number): string[][] {
	const most = Math.max(...values, 0);
	const eighths = values.map((value) => (value > 0 ? Math.max(1, Math.round((value / most) * height * 8)) : 0));
	return Array.from({ length: height }, (_, row) => {
		const below = (height - 1 - row) * 8;
		return eighths.map((each) => EIGHTHS[Math.min(8, Math.max(0, each - below))] as string);
	});
}

/** The days below the columns, and the months below those, each where it begins. */
export function columnLabels(periods: readonly Period[], cells: number): { days: string; months: string } {
	const days = periods.map(({ from }) => String(from.getDate()).padEnd(cells)).join("");
	let months = "";
	periods.forEach(({ from }, index) => {
		const isNew = index === 0 || from.getMonth() !== periods[index - 1]?.from.getMonth();
		const at = index * cells;
		if (isNew && months.length <= at) months = `${months.padEnd(at)}${MONTHS[from.getMonth()]} `;
	});
	return { days: days.trimEnd(), months: months.trimEnd() };
}
