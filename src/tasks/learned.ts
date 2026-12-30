// What agents learned lately, as kalfa keeps it (CONTEXT.md, "Learned"; ADR-0031): the rules and memory records they
// wrote, which count at once, so you look at them afterwards and take back what you do not want.
import { type KalfaRun, kalfa, kalfaJson } from "../kalfa/program.ts";

export interface LearnedChange {
	kind: "rule" | "skill" | "record";
	id: string;
	/** "personal" for one that holds everywhere, else its project's key. */
	layer: string;
	change: "added" | "changed" | "removed";
	summary?: string;
}

/** One write of an agent, of one rule or record or of several. */
export interface Learned {
	/** What names it, to take it back. */
	commit: string;
	at: number;
	changes: LearnedChange[];
}

/** How far back they are shown. */
export const LEARNED_DAYS = 30;

export async function loadLearned(run: KalfaRun): Promise<Learned[]> {
	const { learned } = await kalfaJson<{ learned: (Omit<Learned, "at"> & { at: string })[] }>(
		["memory", "recent", "--days", String(LEARNED_DAYS)],
		run,
	);
	return learned.map(({ commit, at, changes }) => ({ commit, at: Date.parse(at), changes }));
}

/** Takes a write back; kalfa refuses one that a later write changed again. */
export async function undoLearned({ commit }: Learned, run: KalfaRun): Promise<void> {
	await kalfa(["memory", "undo", commit], run);
}
