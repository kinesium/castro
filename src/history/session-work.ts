// What is done with pi's session files off the agent's main thread, in the worker or where there is none.
import { countUsage } from "../usage/usage-count.ts";
import { scanSessions } from "./scan.ts";
import type { SessionWork } from "./scan-in-background.ts";
import { sessionFiles } from "./session-files.ts";

export async function workOnSessions({ does, home, sessionsDir, history }: SessionWork): Promise<void> {
	if (does === "scan") await scanSessions({ home, sessionsDir, history });
	else await countUsage({ home, files: sessionFiles(sessionsDir) });
}
