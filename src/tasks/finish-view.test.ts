import { stripTerminalSequences } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { Paint, tonesOf } from "../tui/tones.ts";
import { FinishView, type FinishViewOptions } from "./finish-view.ts";
import type { DeleteChoice } from "./finishing.ts";

const paint = new Paint(tonesOf({}), "truecolor");

const branch = (target: string): DeleteChoice => ({ kind: "branch", target, ticked: true });

async function finishView(choices: DeleteChoice[], more: Partial<FinishViewOptions> = {}): Promise<FinishView> {
	const view = new FinishView({
		task: "login",
		askOutcome: false,
		finished: true,
		plan: Promise.resolve({ main: "/repo", choices }),
		paint: () => paint,
		requestRender: () => {},
		done: () => {},
		height: () => 30,
		...more,
	});
	await new Promise((resolve) => setImmediate(resolve));
	return view;
}

const screenOf = (view: FinishView) => view.render(100).map(stripTerminalSequences);

describe("finishing a task", () => {
	it("scrolls what does not fit between its header and its keys, which always show", async () => {
		const view = await finishView(
			Array.from({ length: 24 }, (_, index) => branch(`feat/${index}`)),
			{ height: () => 16 },
		);
		let shown = screenOf(view);
		expect(shown).toHaveLength(16);
		expect(shown.join("\n")).toContain("branch feat/0");
		expect(shown.join("\n")).toMatch(/↓ \d+ more/);
		expect(shown.join("\n")).not.toMatch(/↑ \d+ more/);
		expect(shown.at(-1)).toContain("↵ finish");
		for (let step = 0; step < 24; step++) view.handleInput("\x1b[B");
		shown = screenOf(view);
		expect(shown).toHaveLength(16);
		expect(shown.join("\n")).toContain("● branch feat/23");
		expect(shown.join("\n")).toMatch(/↑ \d+ more/);
		expect(shown.join("\n")).not.toMatch(/↓ \d+ more/);
		expect(shown.at(-1)).toContain("↵ finish");
		view.dispose();
	});

	it("opens again as you left it, in a plan made again, as after a handoff set it aside", async () => {
		const choices = (): DeleteChoice[] => [
			branch("feat/login"),
			{ kind: "worktree", target: "/repo-login", ticked: false, loss: "1 uncommitted change" },
		];
		const first = await finishView(choices());
		first.handleInput(" ");
		first.handleInput("\x1b[B");
		first.handleInput(" ");
		const state = first.state();
		first.dispose();
		expect(state.ticked).toEqual(["worktree /repo-login"]);

		const again = await finishView(choices(), { restore: state });
		const screen = screenOf(again).join("\n");
		expect(screen).toContain("○ branch feat/login");
		expect(screen).toContain("❯ ● worktree /repo-login");
		again.dispose();

		// Set aside before its plan was known, it keeps the plan's own ticks.
		const early = await finishView([], { plan: new Promise(() => {}) });
		const unknown = early.state();
		early.dispose();
		expect(unknown.ticked).toBeUndefined();
		const fresh = await finishView(choices(), { restore: unknown });
		expect(screenOf(fresh).join("\n")).toContain("● branch feat/login");
		fresh.dispose();
	});
});
