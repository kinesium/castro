// How an agent ends: for good, as you quit it, or for a while only, as when it restarts in its own place or its terminal
// goes away under it, which Casterm opens again with the session. pi tells its extensions that the session shuts down,
// but not which of them it is.
import type { EventEmitter } from "node:events";
import { setImmediate as nextMacrotask } from "node:timers/promises";

let stoppedBySignal = false;
let terminalLost = false;
let restarting = false;
let watchingSignals = false;

/** The errors of a standard stream whose terminal went away, as pi's interactive mode counts them. */
const DEAD_TERMINAL_ERRORS = new Set(["EIO", "EPIPE", "ENOTCONN", "ENOTTY"]);

/** Notes that the agent ends only to start again in the same process. */
export function endsToRestart(): void {
	restarting = true;
}

/**
 * Whether the agent ends for a while only: to start again in its place, or stopped by a signal or the loss of its
 * terminal, as Casterm's end stops it before Casterm resumes the session. Answered after a macrotask, since pi's own
 * handlers may get there before the listeners that tell.
 */
export async function stopsForAWhile(): Promise<boolean> {
	await nextMacrotask();
	return stoppedBySignal || terminalLost || restarting;
}

/** Whether an agent whose session shuts down quits for good. */
export const quitsForGood = async (): Promise<boolean> => !(await stopsForAWhile());

/**
 * Calls back when a standard stream fails as one does whose terminal went away, which pi's interactive mode quits on.
 * It only listens: an error that is no terminal's going away is thrown on, as Node would, when no other listener takes
 * it.
 */
export function onTerminalLost(streams: readonly EventEmitter[], lost: () => void): void {
	for (const stream of streams) {
		stream.on("error", (error: NodeJS.ErrnoException) => {
			if (error.code && DEAD_TERMINAL_ERRORS.has(error.code)) lost();
			else if (stream.listenerCount("error") === 1) throw error;
		});
	}
}

/**
 * pi ends the session with reason "quit" when you quit, when it gets SIGHUP or SIGTERM, and when its terminal goes
 * away, which on a busy Mac can reach pi before the signal. Only your quitting ends the agent for good. Called only once
 * pi's interactive mode has installed its own handlers, which exit the process; a listener alone would keep Node from
 * exiting on these signals.
 */
export function watchStopSignals(): void {
	if (watchingSignals) return;
	watchingSignals = true;
	for (const signal of ["SIGHUP", "SIGTERM"] as const) {
		process.on(signal, () => {
			stoppedBySignal = true;
		});
	}
	onTerminalLost([process.stdin, process.stdout, process.stderr], () => {
		terminalLost = true;
	});
}
