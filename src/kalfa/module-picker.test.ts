import { describe, expect, it } from "vitest";
import { plainLines } from "../../test/support/framed.ts";
import { Paint, tonesOf } from "../tui/tones.ts";
import { ModulePicker } from "./module-picker.ts";
import type { KalfaModule } from "./modules.ts";

const paint = new Paint(tonesOf({}), "truecolor");

const module = (name: string, title: string, more: Partial<KalfaModule> = {}): KalfaModule => ({
	name,
	title,
	summary: `What ${name} gives`,
	description: `What ${name} is, at more length.`,
	isOn: false,
	requires: [],
	...more,
});

const MODULES = [
	module("planner", "Tasks and notes", { isOn: true }),
	module("rules", "Rules", { isOn: true }),
	module("agents", "Agents", { first: "Casterm or booster", requires: ["planner"] }),
];

function picker() {
	let chosen: ReadonlySet<string> | undefined | "pending" = "pending";
	const component = new ModulePicker(MODULES, {
		paint: () => paint,
		height: () => 30,
		requestRender: () => {},
		done: (on) => {
			chosen = on;
		},
	});
	const press = (...keys: string[]) => {
		for (const key of keys) component.handleInput(key);
	};
	return { press, lines: () => plainLines(component, 100), chosen: () => chosen };
}

const DOWN = "\x1b[B";

describe("the Modules to choose from", () => {
	it("show what is on, what each gives, and the one you are on in full", () => {
		const { press, lines } = picker();
		press(DOWN, DOWN);
		const shown = lines();
		expect(shown[0]).toMatch(/What agents work by ─+ 2 of 3 on/);
		expect(shown.slice(1, -1)).toEqual([
			"",
			"  ● Tasks and notes  What planner gives",
			"  ● Rules            What rules gives",
			"❯ ○ Agents           What agents gives  needs Casterm or booster",
			"",
			"What agents is, at more length.",
			"Needs Casterm or booster before it does anything. Turned on with it: Tasks and notes.",
			"",
			"What is on here is on in every harness of this Mac that uses kalfa.",
			"",
		]);
	});

	it("turn on with what they require, and off with what requires them", () => {
		const { press, chosen } = picker();
		press(" ", DOWN, DOWN, " ", "\r");
		expect(chosen()).toEqual(new Set(["rules", "agents", "planner"]));
		press("\x1b[A", "\x1b[A", " ", "\r");
		expect(chosen()).toEqual(new Set(["rules"]));
		press("\x1b");
		expect(chosen()).toBeUndefined();
	});
});
