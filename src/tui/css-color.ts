// Colors as a theme's file writes them, which is CSS: `#1d2132`, `oklch(0.88 0.07 42 / 0.5)`, `rgb(255 255 255 / 0.07)`
// and the like.
import { type Color, rgbColor } from "@earendil-works/pi-tui";

/** Red, green and blue as light adds them up, each from 0 to 1 where a screen can show it. */
type Light = [r: number, g: number, b: number];

const toLight = (part: number) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4);
const toScreen = (light: number) => {
	const held = Math.min(1, Math.max(0, light));
	return held <= 0.0031308 ? held * 12.92 : 1.055 * held ** (1 / 2.4) - 0.055;
};
const ofScreen = (parts: Light): Light => parts.map((part) => toLight(Math.min(1, Math.max(0, part)))) as Light;

function ofOklab(lightness: number, a: number, b: number): Light {
	const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
	];
}

function ofLab(lightness: number, a: number, b: number): Light {
	const middle = (lightness + 16) / 116;
	const part = (at: number) => (at > 6 / 29 ? at ** 3 : (at - 4 / 29) * 3 * (6 / 29) ** 2);
	const [x, y, z] = [0.964296 * part(middle + a / 500), part(middle), 0.825105 * part(middle - b / 200)];
	return [
		3.134136 * x - 1.617386 * y - 0.490662 * z,
		-0.978795 * x + 1.916254 * y + 0.033443 * z,
		0.071955 * x - 0.228977 * y + 1.405386 * z,
	];
}

function ofHsl(hue: number, saturation: number, lightness: number): Light {
	const part = (shift: number) => {
		const at = (((shift + hue / 30) % 12) + 12) % 12;
		return lightness - saturation * Math.min(lightness, 1 - lightness) * Math.max(-1, Math.min(at - 3, 9 - at, 1));
	};
	return ofScreen([part(0), part(8), part(4)]);
}

function ofHwb(hue: number, white: number, black: number): Light {
	const whole = Math.max(1, white + black);
	const [w, k] = [white / whole, black / whole];
	return ofScreen(ofHsl(hue, 1, 0.5).map((part) => toScreen(part) * (1 - w - k) + w) as Light);
}

const polar = (chroma: number, hue: number): [number, number] => {
	const turned = (hue * Math.PI) / 180;
	return [chroma * Math.cos(turned), chroma * Math.sin(turned)];
};

/** How much of a circle each unit of an angle is. */
const CIRCLES: Record<string, number> = { "": 360, deg: 360, grad: 400, rad: 2 * Math.PI, turn: 1 };

/** Reads a color; undefined for what is none. How much of it there is does not count, as a terminal has no such thing. */
export function cssColor(css: string): Color | undefined {
	const digits = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(css.trim())?.[1];
	if (digits) {
		const whole = digits.length < 6 ? [...digits].map((digit) => digit + digit).join("") : digits;
		const at = (index: number) => Number.parseInt(whole.slice(index * 2, index * 2 + 2), 16);
		return rgbColor(at(0), at(1), at(2));
	}
	const [, name, inside] = /^([a-z]+)\(([^()]*)\)$/i.exec(css.trim()) ?? [];
	if (!name || inside === undefined) return undefined;
	const parts = inside
		.replace(/[,/]/g, " ")
		.trim()
		.split(/\s+/)
		.map((part): [number, string] | undefined => {
			if (part === "none") return [0, ""];
			const [, number, unit] = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([a-z]*|%)$/i.exec(part) ?? [];
			return number === undefined ? undefined : [Number(number), unit ?? ""];
		});
	if (parts.length < 3 || parts.length > 4 || parts.some((part) => !part)) return undefined;
	let isWrong = false;
	const share = (at: number, whole: number) => {
		const [value, unit] = parts[at] as [number, string];
		if (unit !== "" && unit !== "%") isWrong = true;
		return unit === "%" ? (value / 100) * whole : value;
	};
	const degrees = (at: number) => {
		const [value, unit] = parts[at] as [number, string];
		const circle = CIRCLES[unit.toLowerCase()];
		if (!circle) isWrong = true;
		return (value / (circle ?? 360)) * 360;
	};
	const read: Record<string, () => Light> = {
		rgb: () => ofScreen([share(0, 255) / 255, share(1, 255) / 255, share(2, 255) / 255]),
		hsl: () => ofHsl(degrees(0), share(1, 100) / 100, share(2, 100) / 100),
		hwb: () => ofHwb(degrees(0), share(1, 100) / 100, share(2, 100) / 100),
		oklab: () => ofOklab(share(0, 1), share(1, 0.4), share(2, 0.4)),
		oklch: () => ofOklab(share(0, 1), ...polar(share(1, 0.4), degrees(2))),
		lab: () => ofLab(share(0, 100), share(1, 125), share(2, 125)),
		lch: () => ofLab(share(0, 100), ...polar(share(1, 150), degrees(2))),
	};
	const light = read[name.toLowerCase().replace(/^(rgb|hsl)a$/, "$1")]?.();
	if (!light || isWrong) return undefined;
	const [r, g, b] = light.map((part) => Math.round(toScreen(part) * 255)) as Light;
	return rgbColor(r, g, b);
}
