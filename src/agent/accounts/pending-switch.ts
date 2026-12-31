// A model under another account that you chose while the session's turn runs, which the session moves to as that ends
// (switching.ts), or with which a run goes on that its account's limit stops (../hold.ts).
import type { Model } from "../routed-model.ts";

export interface Switch {
	model: Model;
	/** The account's name, as you see it. */
	account: string;
}

/** The switch that waits, which a later choice replaces. */
export const pendingSwitch: { wanted?: Switch } = {};

/** Takes the switch that waits, for what answers it before the turn ends. */
export function takePendingSwitch(): Switch | undefined {
	const { wanted } = pendingSwitch;
	pendingSwitch.wanted = undefined;
	return wanted;
}
