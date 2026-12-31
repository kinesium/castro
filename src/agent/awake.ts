// Keeps the Mac awake while a run works or holds (the spec's "Runs that hold"), so it goes on while you are away: macOS's
// own caffeinate holds off the sleep a Mac left alone goes into, and ends with the agent. Closing the lid, or choosing
// sleep, still puts it to sleep, after which a hold goes by the clock.
import { type ChildProcess, execFile, spawn } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { log } from "../log.ts";
import { readSettings } from "../settings.ts";
import { currentHold, onHoldChange } from "./hold.ts";

/** How long a run lasts before it keeps the Mac awake, which goes to sleep after a minute alone at the soonest. */
const LASTS_MS = 20_000;
/** The longest a hold keeps a Mac awake on its battery, which is until a 5-hour limit's reset at most. */
const LONGEST_ON_BATTERY_MS = 5 * 60 * 60_000;
/** How often a longer hold looks whether the Mac has power. */
const LOOK_FOR_POWER_MS = 5 * 60_000;

// At module level, as a run's work goes on in the session that pi replaces its own with.
const shared: {
	/** Whether the session's settings have its runs keep the Mac awake. */
	isWanted: boolean;
	keeping?: ChildProcess;
	timer?: NodeJS.Timeout;
	followsHolds: boolean;
} = { isWanted: false, followsHolds: false };

function sleepAgain(): void {
	clearTimeout(shared.timer);
	shared.timer = undefined;
	shared.keeping?.kill();
	shared.keeping = undefined;
}

function stayAwake(): void {
	if (shared.keeping) return;
	const keeping = spawn("/usr/bin/caffeinate", ["-i", "-w", String(process.pid)], { stdio: "ignore" });
	shared.keeping = keeping;
	keeping.unref();
	keeping.on("error", (error) => log("runs", `could not keep the Mac awake: ${error.message}`));
	keeping.on("exit", () => {
		if (shared.keeping === keeping) shared.keeping = undefined;
	});
}

const hasPower = (): Promise<boolean> =>
	new Promise((resolve) => {
		execFile("/usr/bin/pmset", ["-g", "ps"], { timeout: 5000 }, (_error, said) => resolve(/'AC Power'/.test(said)));
	});

/** Stays awake through a hold, but on the battery not through one that lasts for days, and again once the run goes on. */
async function awakeThroughHold(): Promise<void> {
	const hold = currentHold();
	if (!hold) return stayAwake();
	const isLong = hold.until !== undefined && hold.until - Date.now() > LONGEST_ON_BATTERY_MS;
	if (!isLong || (await hasPower())) stayAwake();
	else sleepAgain();
	if (!isLong || currentHold() !== hold) return;
	clearTimeout(shared.timer);
	shared.timer = setTimeout(awakeThroughHold, LOOK_FOR_POWER_MS).unref();
}

/** Keeps the Mac awake for the agent's runs, unless the settings say not to. */
export function staysAwake(pi: ExtensionAPI): void {
	if (process.platform !== "darwin") return;
	pi.on("session_start", (_event, ctx) => {
		shared.isWanted = ctx.mode === "tui" && readSettings().settings.runs.keepAwake;
		if (shared.followsHolds) return;
		shared.followsHolds = true;
		onHoldChange(() => {
			if (shared.isWanted) void awakeThroughHold();
		});
	});
	pi.on("agent_start", () => {
		if (!shared.isWanted || shared.keeping || shared.timer) return;
		shared.timer = setTimeout(() => {
			shared.timer = undefined;
			stayAwake();
		}, LASTS_MS).unref();
	});
	pi.on("agent_settled", sleepAgain);
	pi.on("session_shutdown", sleepAgain);
}
