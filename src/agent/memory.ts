// The session's memory in the system prompt (the spec's "Memory"): what kalfa's Modules say as the session starts, the
// open tasks, the rules and what was learned (src/agent/kalfa.ts), then Castro's briefing on the project's latest
// sessions. Both are fixed for the session, so the prompt cache stays valid. The briefing is built from the session
// index, which a scan on a worker thread brings up to date first, and shows folded atop the transcript as an entry pi
// never sends to the model; a session resumed later is given the briefing it started with again. A continued session
// starts from its handoff instead. A new session in a worktree that was just made hears that too.
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ExtensionAPI, ExtensionContext, SessionEntry } from "@earendil-works/pi-coding-agent";
import { MAX_SESSIONS, renderBriefing } from "../history/briefing.ts";
import { BRIEFING_ENTRY, HANDOFF_MESSAGE } from "../history/entries.ts";
import { scanInBackground } from "../history/scan-in-background.ts";
import { type IndexedSession, SessionIndex } from "../history/session-index.ts";
import { log } from "../log.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";
import { projectLabel } from "../workspace.ts";
import { kalfaSession } from "./kalfa.ts";
import { Noted } from "./look/noted.ts";
import { taskSession } from "./task-session.ts";

/** The system prompt's section Castro keeps the session's memory in. */
const MEMORY_SECTION = "memory";

/** How long a session's first run waits for its briefing, past which it starts without one. */
const BRIEFING_WAIT_MS = 5_000;

/** How long after it was made a worktree counts as new. */
const NEW_WORKTREE_MS = 10 * 60_000;

/** The briefing entry's data: its text, and how many sessions it tells of, for its folded line. */
export interface BriefingData {
	text: string;
	sessions: number;
}

/** The session's briefing: decided once, as it is ready or as the first run starts, whichever comes first. */
const briefing: { decided?: string; building?: Promise<BriefingData | undefined> } = {};
/** What a new session has to know of its checkout, if anything. */
let checkout = "";

const recentListeners = new Set<(sessions: readonly IndexedSession[]) => void>();

/** Calls back with the project's latest sessions once a new session knows them; returns how to stop. */
export function onRecentSessions(listener: (sessions: readonly IndexedSession[]) => void): () => void {
	recentListeners.add(listener);
	return () => recentListeners.delete(listener);
}

function recorded(entries: readonly SessionEntry[]): BriefingData | undefined {
	for (let index = entries.length - 1; index >= 0; index--) {
		const entry = entries[index];
		if (entry?.type === "custom" && entry.customType === BRIEFING_ENTRY) return entry.data as BriefingData;
	}
	return undefined;
}

/** A new session has no conversation yet, and does not carry on from another through a handoff. */
function isNew(entries: readonly SessionEntry[]): boolean {
	return !entries.some(
		(entry) => entry.type === "message" || (entry.type === "custom_message" && entry.customType === HANDOFF_MESSAGE),
	);
}

/** Whether a checkout is a worktree somebody just made, which has nothing installed yet. */
function isNewWorktree(root: string): boolean {
	// A worktree's .git is a file, and the main checkout's a folder.
	const git = statSync(join(root, ".git"), { throwIfNoEntry: false });
	return git?.isFile() === true && Date.now() - git.birthtimeMs < NEW_WORKTREE_MS;
}

async function buildBriefing(ctx: ExtensionContext, project: string): Promise<BriefingData | undefined> {
	const home = homedir();
	try {
		await scanInBackground(home, join(castroAgentDir(home), "sessions"));
		const index = SessionIndex.open(home);
		let sessions: ReturnType<SessionIndex["recent"]>;
		try {
			sessions = index.recent(project, { exclude: ctx.sessionManager.getSessionId(), limit: MAX_SESSIONS });
		} finally {
			index.close();
		}
		for (const listener of recentListeners) listener(sessions);
		const text = renderBriefing({ project: projectLabel(project), sessions, now: Date.now() });
		return { text, sessions: sessions.length };
	} catch (error) {
		log("history", `the briefing could not be built: ${(error as Error).message}`);
		return undefined;
	}
}

/** Fixes the session's briefing, keeping it in the session so the transcript shows it and a resume finds it. */
function decide(pi: ExtensionAPI, data: BriefingData | undefined): string {
	briefing.decided = data?.text ?? "";
	if (data?.text) pi.appendEntry<BriefingData>(BRIEFING_ENTRY, data);
	return briefing.decided;
}

/** The session's briefing, waiting a while for one being built. */
async function settledBriefing(pi: ExtensionAPI): Promise<string> {
	if (briefing.decided !== undefined) return briefing.decided;
	const building = briefing.building;
	if (!building) return decide(pi, undefined);
	const waited = new AbortController();
	const data = await Promise.race([
		building,
		sleep(BRIEFING_WAIT_MS, undefined, { signal: waited.signal }).catch(() => undefined),
	]).finally(() => waited.abort());
	if (briefing.decided !== undefined) return briefing.decided;
	if (!data) log("history", "the first run started before the briefing was ready, so it has none");
	return decide(pi, data);
}

export function sessionMemory(pi: ExtensionAPI): void {
	pi.registerEntryRenderer<BriefingData>(BRIEFING_ENTRY, (entry, options) => {
		const data = entry.data;
		if (!data?.text) return undefined;
		return new Noted({
			name: "Briefing",
			says: `${data.sessions} recent ${data.sessions === 1 ? "session" : "sessions"}`,
			text: data.text,
			isOpen: options.expanded,
			isOnLanding: true,
		});
	});

	// After the session's place is known (src/agent/tasks.ts), which says whose sessions the briefing tells of.
	pi.on("session_start", (_event, ctx) => {
		briefing.decided = undefined;
		briefing.building = undefined;
		checkout = "";
		const entries = ctx.sessionManager.getEntries();
		const kept = recorded(entries);
		const project = taskSession.project;
		if (isNew(entries) && isNewWorktree(taskSession.workspace?.root ?? ctx.cwd))
			checkout =
				"This checkout is a worktree that was just made, so install what the project needs before you build or test.";
		if (kept || !isNew(entries) || !project) {
			briefing.decided = kept?.text ?? "";
			return;
		}
		const building = buildBriefing(ctx, project);
		briefing.building = building;
		void building.then((data) => {
			if (briefing.building === building && briefing.decided === undefined) decide(pi, data);
		});
	});

	pi.on("before_agent_start", async (event) => {
		const [latest] = await Promise.all([settledBriefing(pi), kalfaSession.started()]);
		const memory = [kalfaSession.context, latest, checkout].filter(Boolean).join("\n\n");
		if (memory) event.systemPromptOptions.sections[MEMORY_SECTION] = memory;
	});
}
