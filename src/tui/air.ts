// What moves in the dark around the lamp, as it does behind a window that wears the same theme: sparks that rise from
// embers below, or the light that water gathers in lines as it drifts.
import type { Place } from "./lamp.ts";

/** How much light there is at a place under water, around 1: two waves over each other, whose crests are bright lines. */
export function underWater({ x, y }: Place, ms: number): number {
	const seconds = ms / 1000;
	const one = Math.sin(x * 0.11 + seconds * 0.5 + 1.3 * Math.sin(y * 0.09 - seconds * 0.3));
	const other = Math.sin(y * 0.16 - seconds * 0.42 + 1.1 * Math.sin(x * 0.07 + seconds * 0.26));
	return 0.72 + 0.85 * (1 - Math.abs(one + other) / 2) ** 5;
}

export interface Spark {
	column: number;
	/** The cell with its one dot, in Braille, whose eight places have it climb by a quarter of a line at a time. */
	sign: string;
	/** How bright it is, from 0 to 1. */
	light: number;
}

/** For how many columns there is one spark. */
const COLUMNS = 7;
/** Where in a cell each dot of Braille is, by its column and then from above. */
const DOTS = [
	[0x01, 0x02, 0x04, 0x40],
	[0x08, 0x10, 0x20, 0x80],
] as const;
/** A number from 0 to 1 that is always the same for a spark, and tells nobody how it was made. */
const chance = (spark: number, of: number) => {
	const value = Math.sin(spark * 127.1 + of * 311.7) * 43758.5453;
	return value - Math.floor(value);
};

/**
 * The sparks in a room of so many columns and lines, by the line each is on. They rise from its floor in their own time,
 * sway in the hot air, and are out before they come to the top.
 */
export function sparksIn(width: number, lines: number, ms: number): Map<number, Spark[]> {
	const sparks = new Map<number, Spark[]>();
	for (let spark = 0; spark < Math.ceil(width / COLUMNS); spark++) {
		const takes = 6000 + 7000 * chance(spark, 1);
		const passed = ms / takes + chance(spark, 2);
		// Each time it rises somewhere else.
		const time = spark + 1000 * Math.floor(passed);
		const share = passed - Math.floor(passed);
		const sways = (1 + 3 * chance(time, 4)) * share ** 0.5 * Math.sin(share * 9 + 6 * chance(time, 5));
		const across = Math.floor(2 * (chance(time, 6) * width + sways));
		const down = Math.floor(4 * lines * (1 - share * (0.45 + 0.65 * chance(time, 3))));
		const [column, line] = [Math.floor(across / 2), Math.floor(down / 4)];
		if (line < 0 || line >= lines || column < 0 || column >= width) continue;
		const comes = Math.min(1, share / 0.1);
		const flickers = 0.75 + 0.25 * Math.sin(share * 40 + 6 * chance(time, 7));
		const light = comes * (1 - share) ** 0.9 * flickers * (0.55 + 0.45 * chance(time, 8));
		const dot = DOTS[across % 2 === 0 ? 0 : 1][(down % 4) as 0 | 1 | 2 | 3];
		sparks.set(line, [...(sparks.get(line) ?? []), { column, sign: String.fromCodePoint(0x2800 + dot), light }]);
	}
	return sparks;
}
