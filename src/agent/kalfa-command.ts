// /kalfa in the agent: how agents work, asked again any time (src/kalfa/choosing.ts). What you change holds from the
// session on, which loads its skills, commands and context again.
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import type { Component, TUI } from "@earendil-works/pi-tui";
import { usesKalfa } from "../kalfa/choice.ts";
import { type Asker, chooseWorkflow } from "../kalfa/choosing.ts";
import { ModulePicker } from "../kalfa/module-picker.ts";
import { log } from "../log.ts";
import { QuestionView } from "../tui/question.ts";
import { currentLook } from "./look/look.ts";
import { rising, SHEET, sheetHeight, sheetPaint, showOwnOverlay } from "./own-overlays.ts";

function overThePage({ ui }: ExtensionCommandContext, said: string[]): Asker {
	const sheet = <T>(build: (tui: TUI, done: (value: T) => void) => Component) =>
		showOwnOverlay(() => ui.custom<T>((tui, _theme, _keybindings, done) => rising(tui, build(tui, done)), SHEET));
	return {
		ask: async (asks, answers) => {
			const picked = await sheet<number | undefined>(
				(tui, done) =>
					new QuestionView({
						asks,
						answers: answers.map(({ label }) => label),
						about: answers.map(({ about }) => about),
						paint: sheetPaint,
						requestRender: () => tui.requestRender(),
						done,
					}),
			);
			return picked === undefined ? undefined : answers[picked]?.value;
		},
		pick: (modules) =>
			sheet(
				(tui, done) =>
					new ModulePicker(modules, {
						paint: sheetPaint,
						requestRender: () => tui.requestRender(),
						height: () => sheetHeight(tui.terminal.rows, 14),
						done,
					}),
			),
		doing: (line) => ui.notify(line, "info"),
		say: (line) => {
			said.push(line);
			ui.notify(said.join("\n"), "info");
		},
	};
}

export function kalfaCommand(pi: ExtensionAPI): void {
	pi.registerCommand("kalfa", {
		description: "How agents work: the parts of kalfa they have, which keeps tasks, notes, rules and memory, or none",
		handler: async (_args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify(`kalfa is ${usesKalfa() ? "on" : "off"}; castro kalfa in a terminal changes it`, "info");
				return;
			}
			const said: string[] = [];
			try {
				if (!(await chooseWorkflow(overThePage(ctx, said)))) return;
				// pi starts no session anew while the agent works.
				if (!ctx.isIdle()) ctx.ui.notify("It holds once this run ends.", "info");
				while (!ctx.isIdle()) await ctx.waitForIdle();
				await ctx.reload();
				// In the place of what pi says of the reload, on the page, as the context is of the runtime before it.
				if (said.length > 0) currentLook()?.told("said", said.join("\n"));
			} catch (error) {
				log("kalfa", `could not be set up: ${(error as Error).message}`);
				ctx.ui.notify(`kalfa could not be set up: ${(error as Error).message}`, "error");
			}
		},
	});
}
