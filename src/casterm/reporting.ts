// The agent's state in Casterm's sidebar and tabs, what it asks, and the command that resumes its session after a
// restart. Casterm reads other agents' state off their screens; Castro's own word is exact and says what it asks.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { accountNameOf } from "../agent/accounts/known-accounts.ts";
import { currentHold, onHoldChange } from "../agent/hold.ts";
import { isOwnOverlay, promptQuestion } from "../agent/own-overlays.ts";
import { limitsModel } from "../agent/routed-model.ts";
import { quitsForGood, watchStopSignals } from "../agent/stopping.ts";
import { onLimitWindowsChange } from "../agent/usage-tracking.ts";
import { log } from "../log.ts";
import { holdText } from "../runs/hold.ts";
import { mainWindows, readProviderLimits, tightestWindow, windowAt } from "../usage/limit-windows.ts";
import { CastermApi, type CastermPlace, castermPlace } from "./api.ts";

export type AgentState = "idle" | "working" | "blocked";

export interface ReportedState {
	state: AgentState;
	/** What the agent asks, if anything. */
	message?: string;
	/** The command that resumes its session. */
	resume?: string[];
}

/** The limit of the session's account that is closest to running out. */
export interface ReportedLimit {
	account: string;
	/** Which limit it is, as the foot names it: 5h, week, or a model's name for one of its own. */
	window: string;
	/** How much of it is used, in percent. */
	used: number;
	/** When it resets, in seconds since the epoch. */
	resets?: number;
}

export class CastermChannel {
	readonly #api: CastermApi;
	readonly #pane: number;
	/** The session's title, which stands for what the agent does while it asks nothing. */
	#title: string | undefined;
	#last: ReportedState | undefined;
	#limit: ReportedLimit | undefined;
	/** Reports go one after the other, so an older state never lands on a newer one. */
	#sent: Promise<void> = Promise.resolve();
	/** Called with Casterm's error when a report fails. */
	onError: ((message: string) => void) | undefined;

	constructor(place: CastermPlace) {
		this.#api = new CastermApi(place.socket);
		this.#pane = place.pane;
	}

	setTitle(title: string | undefined): void {
		this.#title = title;
		if (this.#last) this.setState(this.#last);
	}

	/** Says again what the agent does as the limit is another one, or used further. */
	setLimit(limit: ReportedLimit | undefined): void {
		if (JSON.stringify(limit) === JSON.stringify(this.#limit)) return;
		this.#limit = limit;
		if (this.#last) this.setState(this.#last);
	}

	setState(state: ReportedState): void {
		this.#last = state;
		void this.#report({ ...state, message: state.message ?? this.#title });
	}

	/** Gives up the session's resume command and its limit, after the reports before it. */
	release(): Promise<void> {
		this.#last = undefined;
		this.#limit = undefined;
		return this.#report({ state: "idle" });
	}

	#report(state: ReportedState): Promise<void> {
		const said = { pane: this.#pane, name: "castro", ...state, ...(this.#limit ? { limit: this.#limit } : {}) };
		this.#sent = this.#sent
			.then(() => this.#api.request<void>("report", said))
			.catch((error: Error) => {
				log("casterm", error.message);
				this.onError?.(error.message);
			});
		return this.#sent;
	}
}

/**
 * How to resume a session: by path, because pi writes the session file only after the first message, and opening a
 * missing path starts the session there while an unknown id is an error. A path also opens a session from another
 * folder without pi's fork prompt. One kept only in memory (--no-session) cannot be resumed.
 */
export function resumeCommand(path: string | undefined): string[] | undefined {
	return path ? ["castro", "--session", path] : undefined;
}

// At module level, so it outlives the extension runtime that pi rebuilds when it replaces the session.
const place = castermPlace();
const channel = place && new CastermChannel(place);

/** Has Casterm show a session's title for the agent's pane, when the agent runs in one. */
export function reportTitle(title: string | undefined): void {
	channel?.setTitle(title);
}

/** The limit of the session's account that is closest to running out, where it is a subscription that tells of any. */
function reportedLimit(ctx: ExtensionContext): ReportedLimit | undefined {
	const model = limitsModel(ctx);
	const now = Date.now();
	const windows = (model && readProviderLimits(model.provider)?.windows) ?? [];
	const window =
		model &&
		tightestWindow(
			mainWindows(
				windows.map((each) => windowAt(each, now)),
				model,
			),
		);
	if (!window) return undefined;
	return {
		account: accountNameOf(model.provider) ?? model.provider,
		window: window.label,
		used: Math.round(window.used),
		...(window.resetsAt === undefined ? {} : { resets: Math.round(window.resetsAt / 1000) }),
	};
}

/**
 * Reports the agent's state, its resume command and its account's limit while it runs in pi's interactive mode in a pane
 * of Casterm's.
 */
export function reportToCasterm(pi: ExtensionAPI): void {
	if (!channel) return;

	let active = false;
	let resume: string[] | undefined;
	let warned = false;
	/** The question open now, if any, which keeps the pane blocked while a run under it starts or ends. */
	let question: { title?: string } | undefined;
	const report = (state: AgentState) => {
		if (!active) return;
		if (question) return channel.setState({ state: "blocked", message: question.title, resume });
		const hold = currentHold();
		channel.setState({ state, resume, ...(hold ? { message: holdText(hold, Date.now()) } : {}) });
	};
	const reportCurrent = (ctx: ExtensionContext) => report(ctx.isIdle() ? "idle" : "working");
	let stopFollowing: (() => void)[] = [];

	pi.on("session_start", (_event, ctx) => {
		// Only the interactive mode is an agent in a pane; print, JSON and RPC runs are commands.
		active = ctx.mode === "tui";
		if (!active) return;
		watchStopSignals();
		channel.onError = (message) => {
			if (warned) return;
			warned = true;
			ctx.ui.notify(`Castro's state does not reach Casterm: ${message}`, "warning");
		};
		resume = resumeCommand(ctx.sessionManager.getSessionFile());
		question = undefined;
		const tellLimit = () => channel.setLimit(reportedLimit(ctx));
		tellLimit();
		stopFollowing = [onHoldChange(() => report("working")), onLimitWindowsChange(tellLimit)];
		reportCurrent(ctx);
	});
	pi.on("model_select", (_event, ctx) => channel.setLimit(active ? reportedLimit(ctx) : undefined));
	pi.on("agent_start", () => report("working"));
	pi.on("agent_settled", () => report("idle"));
	pi.on("ui_prompt_start", (event) => {
		if (isOwnOverlay(event.kind)) return;
		question = { title: promptQuestion(event.kind, event.title) };
		report("blocked");
	});
	pi.on("ui_prompt_end", (event, ctx) => {
		if (isOwnOverlay(event.kind)) return;
		question = undefined;
		reportCurrent(ctx);
	});
	pi.on("session_shutdown", async (event) => {
		for (const stop of stopFollowing) stop();
		stopFollowing = [];
		// Replacing the session keeps the pane; the next session_start reports the new session.
		if (!active || event.reason !== "quit") return;
		if (await quitsForGood()) await channel.release();
	});
}
