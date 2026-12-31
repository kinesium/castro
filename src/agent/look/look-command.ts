// /look: the theme your terminal wears while Castro draws in it, which it puts on as you go through them.
import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import { writeSetting } from "../../settings-file.ts";
import { knownThemes, themeWornBy } from "../../tui/themes.ts";
import { type ThemeChoice, ThemesView } from "../../tui/themes-view.ts";
import { tonesOf, tonesOfTheme } from "../../tui/tones.ts";
import { followsTerminal, keepsItsColors, ownColors, TERMINALS_OWN, terminalColors, tryOn } from "../../tui/wearing.ts";
import { rising, SHEET, sheetHeight, sheetPaint, showOwnOverlay } from "../own-overlays.ts";
import { currentLook } from "./look.ts";
import { isPiThemeChosen, piTheme } from "./pi-theme.ts";

/** Why the terminal has no theme of Castro's to choose here, if so. */
function whyNone(): string | undefined {
	if (followsTerminal())
		return process.env.TERM_PROGRAM === "casterm"
			? "Castro has the theme of Casterm's window here, which Appearance in its ⌘K changes."
			: "Castro has the theme of Booster's window here, which Appearance in its settings changes.";
	if (currentLook()?.isRegular !== false)
		return "In pi's regular mode what Castro draws stays in your terminal, so it has the terminal's own colors. It wears a theme in fullscreen, which TUI mode in /settings turns on.";
	if (isPiThemeChosen())
		return `You chose pi's theme ${piTheme()?.name}, which is made for your terminal's own colors. With pi's system theme, in /settings, the terminal wears Castro's.`;
	if (keepsItsColors()) return "Your terminal keeps its own colors, so Castro draws in those.";
	return undefined;
}

/** Asks which theme you want as the terminal wears each. */
function choose(ctx: ExtensionCommandContext, choices: ThemeChoice[], faults: string[]): Promise<string | undefined> {
	const worn = themeWornBy(terminalColors() ?? {})?.id ?? TERMINALS_OWN;
	return showOwnOverlay(() =>
		ctx.ui.custom<string | undefined>(
			(tui, _theme, _keybindings, done) =>
				rising(
					tui,
					new ThemesView({
						...{ choices, worn, faults, tryOn, done },
						paint: sheetPaint,
						requestRender: () => tui.requestRender(),
						height: () => sheetHeight(tui.terminal.rows, 14),
					}),
				),
			SHEET,
		),
	);
}

export function lookCommand(pi: ExtensionAPI): void {
	pi.registerCommand("look", {
		description: "Choose the theme your terminal wears while Castro is in it",
		getArgumentCompletions: (prefix) =>
			[...knownThemes().all.map(({ id }) => id), TERMINALS_OWN]
				.filter((id) => id.startsWith(prefix.trim()))
				.map((id) => ({ value: id, label: id })),
		handler: async (args, ctx) => {
			if (ctx.mode !== "tui") {
				ctx.ui.notify("Only an agent in a terminal has a look.", "warning");
				return;
			}
			const why = whyNone();
			if (why) {
				ctx.ui.notify(why, "info");
				return;
			}
			const { all, faults } = knownThemes(true);
			const choices = [
				...all.map((theme) => ({
					id: theme.id,
					name: theme.name,
					about: theme.isOwn ? "yours" : "",
					tones: tonesOfTheme(theme),
				})),
				{ id: TERMINALS_OWN, name: "The terminal's own", tones: tonesOf(ownColors()) },
			];
			const wanted = args.trim();
			if (wanted && !choices.some(({ id }) => id === wanted)) {
				ctx.ui.notify(
					`There is no theme called ${wanted}. There are ${choices.map(({ id }) => id).join(", ")}.`,
					"error",
				);
				return;
			}
			const kept = wanted || (await choose(ctx, choices, faults));
			if (kept) writeSetting("look", "theme", JSON.stringify(kept));
			tryOn(undefined);
		},
	});
}
