// A view of Castro's over the whole of a terminal that no agent draws in, as castro sessions and castro usage show one:
// it wears the theme, and the terminal is as it was once the view closes.
import { type Component, getTerminalColorMode, ProcessTerminal, TuiAltScreen } from "@earendil-works/pi-tui";
import { readSettings } from "../settings.ts";
import { recordRunningVersion, screenTitle } from "../setup/running.ts";
import { standStill } from "../tui/motion.ts";
import { Paint, tonesOf } from "../tui/tones.ts";
import { dressTerminal } from "../tui/wearing.ts";

/** How long the terminal has to say what its colors are, before it is taken to be dark. */
const COLORS_MS = 200;

/** What a view draws with and closes itself by. */
export interface FullScreen {
	paint: () => Paint;
	requestRender: () => void;
	close: () => void;
	height: () => number;
	/** It has the whole screen, down to the last row. */
	fills: true;
}

/** Shows a view until it closes itself, under the name of its command. */
export async function showFullScreen(
	name: string,
	make: (screen: FullScreen) => Component & { dispose(): void },
): Promise<void> {
	// It may stay open for long, as in a tab of its own, so an update keeps its version meanwhile.
	process.title = screenTitle(name);
	recordRunningVersion();
	if (!readSettings().settings.look.motion) standStill();
	dressTerminal();
	const terminal = new ProcessTerminal();
	const tui = new TuiAltScreen(terminal, false);
	let paint = new Paint(tonesOf({}), getTerminalColorMode());
	let isClosed = false;
	let finish: () => void = () => {};
	const finished = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const view = make({
		paint: () => paint,
		requestRender: () => tui.requestRender(),
		close: () => finish(),
		height: () => terminal.rows,
		fills: true,
	});
	tui.setFocus(view);
	tui.start();
	// Drawn once the terminal's colors are known, so it does not change color as it opens.
	void tui
		.queryTerminalColors({ timeoutMs: COLORS_MS })
		.then(
			(colors) => {
				paint = new Paint(tonesOf(colors), getTerminalColorMode());
			},
			() => undefined,
		)
		.then(() => {
			if (isClosed) return;
			tui.setLayoutRoot(view);
			tui.requestRender(true);
		});
	await finished;
	isClosed = true;
	view.dispose();
	// Back to the screen as it was, rather than the view's last frame left in your scrollback.
	tui.stop({ preserveScreen: true });
}
