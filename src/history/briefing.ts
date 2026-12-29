// A new session's briefing (CONTEXT.md, "Briefing"; the spec's "Tasks and sessions"): the last sessions of all the
// project's worktrees that did something, each with when, its task, its line and its id. What it works on, kalfa says
// (ADR-0031). It goes into the system prompt as the session starts, so it stays under about 400 tokens, each line cut
// to one short line.
import { estimateTokens } from "../tokens.ts";
import { sessionLine } from "./session-facts.ts";
import type { IndexedSession } from "./session-index.ts";

export const BRIEFING_TOKEN_CAP = 400;
/** At most how many sessions a briefing names, as the spec's "5 to 8". */
export const MAX_SESSIONS = 8;
/** A session's id as a briefing shows it: pi's ids begin with their time, so this much tells one from another. */
const SHORT_ID = 13;

export interface BriefingInput {
	/** The project's name, as castro for its folder castro-3f9a1c2e. */
	project: string;
	/** Its sessions that did something, the latest first. */
	sessions: readonly IndexedSession[];
	now: number;
}

/** How long ago, in a word or two: 5m ago, 3h ago, yesterday, 4d ago, 3w ago. */
export function ago(then: number, now: number): string {
	const minutes = Math.max(0, Math.round((now - then) / 60_000));
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes}m ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours}h ago`;
	const days = Math.round(hours / 24);
	if (days === 1) return "yesterday";
	if (days < 14) return `${days}d ago`;
	return `${Math.round(days / 7)}w ago`;
}

export function shortSessionId(id: string): string {
	return id.slice(0, SHORT_ID);
}

function sessionEntry(session: IndexedSession, now: number): string {
	const tasks = session.digest.tasks.length > 0 ? `, ${session.digest.tasks.join(", ")}` : "";
	return `- ${ago(session.active, now)}${tasks}: ${sessionLine(session.digest)} (${shortSessionId(session.id)})`;
}

function render({ project, now }: BriefingInput, sessions: readonly IndexedSession[]): string {
	return [
		`The latest sessions of the project ${project} that did something, by id, which the history tool reads:`,
		...sessions.map((session) => sessionEntry(session, now)),
	].join("\n");
}

/** The briefing, or nothing for a project with no sessions to tell of. */
export function renderBriefing(input: BriefingInput): string {
	let sessions = input.sessions.slice(0, MAX_SESSIONS);
	if (sessions.length === 0) return "";
	let text = render(input, sessions);
	// Past its cap, the oldest go first.
	while (estimateTokens(text) > BRIEFING_TOKEN_CAP && sessions.length > 1) {
		sessions = sessions.slice(0, -1);
		text = render(input, sessions);
	}
	return text;
}
