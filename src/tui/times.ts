// Times as Castro writes them for you: when a limit window begins anew, how long something took and how long ago it was.
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** The time of day: 15:00. */
export function clock(time: number): string {
	const date = new Date(time);
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** The day of a time to come with the time of day: Mon 09:00, or past the week Jan 12 09:00. */
function dayAndClock(time: number, now: number): string {
	const isThisWeek = time - now < 6 * DAY;
	const day: Intl.DateTimeFormatOptions = isThisWeek ? { weekday: "short" } : { month: "short", day: "numeric" };
	return `${new Date(time).toLocaleDateString("en-US", day)} ${clock(time)}`;
}

/** A time to come, as briefly as is clear: 15:00, or past a day with the day. */
export const timeText = (time: number, now: number): string =>
	time - now < DAY ? clock(time) : dayAndClock(time, now);

/** How long something still takes, by its two largest units: 28s, 42m, 3h 48m, 2d 5h. */
export function leftText(left: number): string {
	if (left < MINUTE) return `${Math.max(0, Math.ceil(left / 1000))}s`;
	if (left < HOUR) return `${Math.floor(left / MINUTE)}m`;
	if (left < DAY) {
		const minutes = Math.floor((left % HOUR) / MINUTE);
		return `${Math.floor(left / HOUR)}h${minutes ? ` ${String(minutes).padStart(2, "0")}m` : ""}`;
	}
	const hours = Math.floor((left % DAY) / HOUR);
	return `${Math.floor(left / DAY)}d${hours ? ` ${hours}h` : ""}`;
}

/** When something resets, as briefly as is clear: in 42m, in 3h 48m, or on a day and time within the week. */
export function resetText(resetsAt: number, now: number): string {
	const left = resetsAt - now;
	if (left < MINUTE) return "now";
	return left < DAY ? leftText(left) : dayAndClock(resetsAt, now);
}

/** A length of time as people write it. */
export function lasted(ms: number): string {
	if (ms < 9950) return `${(ms / 1000).toFixed(1)}s`;
	if (ms < 59_500) return `${Math.round(ms / 1000)}s`;
	const seconds = Math.round(ms / 1000);
	if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
	return `${Math.floor(seconds / 3600)}h ${String(Math.floor((seconds % 3600) / 60)).padStart(2, "0")}m`;
}

/** How long ago a time was, briefly: 12s, 4m, 2h, 3d. */
export function ago(time: number, now: number): string {
	const elapsed = Math.max(0, now - time);
	if (elapsed < MINUTE) return `${Math.floor(elapsed / 1000)}s`;
	if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)}m`;
	if (elapsed < DAY) return `${Math.floor(elapsed / HOUR)}h`;
	return `${Math.floor(elapsed / DAY)}d`;
}
