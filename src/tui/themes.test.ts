import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { colorToHex, colorToRgb } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { cssColor } from "./css-color.ts";
import { colorsOf, readThemes, themeWornBy } from "./themes.ts";
import { contrast, tonesOf } from "./tones.ts";

describe("colors in CSS", () => {
	it.each([
		"#ff8a3d",
		"#ff8a3dff",
		"rgb(255 138 61)",
		"rgba(255, 138, 61, 1)",
		"rgb(100% 54.12% 23.92%)",
		"hsl(23.81 100% 61.96%)",
		"hsl(0.06614turn, 100%, 61.96%)",
		"hwb(23.81 23.92% 0%)",
		"oklch(0.7509 0.1674 50.74)",
		"oklab(75.09% 0.106 0.1296)",
		"lab(70 41.59 59.6)",
		"lch(70 72.68 55.09)",
	])("read %s as the same orange", (css) => {
		const color = cssColor(css);
		const { r, g, b } = colorToRgb(color as NonNullable<typeof color>);
		for (const [part, wanted] of [
			[r, 255],
			[g, 138],
			[b, 61],
		] as const)
			expect(Math.abs(part - wanted)).toBeLessThanOrEqual(1);
	});

	it.each(["", "#12", "red", "rgb(1 2)", "rgb(1 2 3 4 5)", "oklch(a b c)", "rgb(1 2 3", "hsl(2px 1% 1%)"])(
		"take %j for none",
		(css) => expect(cssColor(css)).toBeUndefined(),
	);
});

describe("the themes", () => {
	it("change only what they name, and say why a file is none", () => {
		const folder = () => mkdtempSync(join(tmpdir(), "castro-themes-"));
		const [own, others] = [folder(), folder()];
		const file = (folder: string, name: string, theme: unknown) =>
			writeFileSync(join(folder, name), typeof theme === "string" ? theme : JSON.stringify(theme));
		file(own, "mine.json", { name: "Mine", from: "ember", colors: { accent: "#ff0000" } });
		file(own, "deeper.json", { name: "Deeper", from: "mine", terminal: { brightRed: "#00ff00" } });
		file(own, "plum.json", { name: "Plum" });
		file(own, "round.json", { name: "Round", from: "round" });
		file(own, "wrong.json", { name: "Wrong", colors: { ink: "white" } });
		file(own, "broken.json", "no JSON");
		file(others, "mine.json", { name: "Another" });
		const { all, faults } = readThemes([own, others, join(own, "nowhere")]);
		const theme = (id: string) => all.find((each) => each.id === id) as (typeof all)[number];
		expect(all.map(({ id }) => id)).toEqual([
			"ember",
			"deep-water",
			"agent-light",
			"smoke",
			"plum",
			"frost",
			"deeper",
			"mine",
		]);
		expect(colorToHex(theme("deeper").colors.accent)).toBe("#ff0000");
		expect(colorToHex(theme("deeper").terminal[9] as never)).toBe("#00ff00");
		expect(theme("deeper").colors.ink).toEqual(theme("ember").colors.ink);
		expect([theme("deeper").air, theme("smoke").air]).toEqual(["embers", "water"]);
		for (const why of ["has this name", "goes round", "colors.ink is no color", "JSON"])
			expect(faults.some((fault) => fault.includes(why))).toBe(true);
	});

	it("are known by the colors of a terminal that wears them, which then can be read", () => {
		const { all } = readThemes([]);
		for (const theme of all) {
			// Two that differ only in their glass are one in a terminal.
			const known = themeWornBy(colorsOf(theme), all);
			expect(known?.colors).toEqual(theme.colors);
			const { ground, text, soft, muted, faint, works, acts, asks, done, failed, accent, link } = tonesOf(
				colorsOf(theme),
			);
			for (const ink of [text, soft, muted, faint, works, acts, asks, done, failed, accent, link])
				expect(contrast(ink, ground)).toBeGreaterThanOrEqual(4.5);
		}
		const [ember] = all;
		const other = { ...colorsOf(ember as never), background: { r: 0, g: 0, b: 0 } };
		expect(themeWornBy(other, all)).toBeUndefined();
	});
});
