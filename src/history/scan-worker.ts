// The worker thread that reads pi's session files, so the agent's terminal never stalls on it. The build emits this as
// an entry of its own beside pi's bundle (build/castro-build-hooks.ts); it imports nothing of pi's.
import { workerData } from "node:worker_threads";
import type { SessionWork } from "./scan-in-background.ts";
import { workOnSessions } from "./session-work.ts";

await workOnSessions(workerData as SessionWork);
