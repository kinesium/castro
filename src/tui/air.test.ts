import { describe, expect, it } from "vitest";
import { sparksIn, underWater } from "./air.ts";

describe("what moves around the lamp", () => {
	it("is sparks that climb inside the room and go out", () => {
		const at = (ms: number) =>
			[...sparksIn(120, 20, ms)].flatMap(([line, own]) => own.map((spark) => ({ ...spark, line })));
		const seen = Array.from({ length: 200 }, (_, step) => at(step * 250));
		for (const spark of seen.flat()) {
			expect(spark.line).toBeGreaterThanOrEqual(0);
			expect(spark.line).toBeLessThan(20);
			expect(spark.column).toBeLessThan(120);
			expect(spark.light).toBeLessThanOrEqual(1);
		}
		// There are some at any time, and brighter ones below than above.
		expect(Math.min(...seen.map((sparks) => sparks.length))).toBeGreaterThan(2);
		const mean = (from: number, to: number) => {
			const lights = seen.flat().filter(({ line }) => line >= from && line < to);
			return lights.reduce((sum, { light }) => sum + light, 0) / lights.length;
		};
		expect(mean(12, 18)).toBeGreaterThan(mean(0, 8));
		expect(at(1234)).toEqual(at(1234));
	});

	it("is water whose light stays about as much as it was", () => {
		const lights = Array.from({ length: 4000 }, (_, at) => underWater({ x: at % 97, y: at % 41 }, at * 37));
		const mean = lights.reduce((sum, light) => sum + light, 0) / lights.length;
		expect(mean).toBeGreaterThan(0.8);
		expect(mean).toBeLessThan(1.15);
		expect(Math.max(...lights)).toBeGreaterThan(1.4);
	});
});
