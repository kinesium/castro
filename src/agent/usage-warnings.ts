// Warnings about usage (the spec's "Usage"): an account passes a share of one of its limits, which one agent says, the
// one that learned it, also in Casterm wherever you are; and a task's requests on accounts with an API key have cost
// more than you set, which its agent says once.
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { CastermApi, castermPlace } from "../casterm/api.ts";
import { log } from "../log.ts";
import { readSettings } from "../settings.ts";
import { resetsWhen, windowWhat } from "../usage/limit-hits.ts";
import { type LimitWindow, windowsThatPassed } from "../usage/limit-windows.ts";
import { usageAccounts } from "../usage/usage-accounts.ts";
import { UsageHistory } from "../usage/usage-history.ts";
import { fileUsageSource } from "../usage/usage-source.ts";
import { money } from "../usage/usage-table.ts";
import { accountNameOf } from "./accounts/known-accounts.ts";
import { limitsModel } from "./routed-model.ts";
import { taskSession } from "./task-session.ts";
import { onLimitsLearned } from "./usage-tracking.ts";

/** What an account's use of a limit is, as a title, and when that resets. */
function limitWarning(account: string, window: LimitWindow, now: number): { title: string; body: string } {
	const title = `${account} has used ${Math.round(window.used)}% of its ${windowWhat(window)}`;
	return { title, body: window.resetsAt === undefined ? "" : `It resets ${resetsWhen(window.resetsAt, now)}.` };
}

/** What a task has cost on accounts with an API key, over all its sessions. */
function paidFor(
	history: UsageHistory,
	{ project, id }: { project: string; id: string },
	isPaid: (provider: string) => boolean,
): number {
	return history.costOf(project, id).reduce((sum, { provider, cost }) => sum + (isPaid(provider) ? cost : 0), 0);
}

export function usageWarnings(pi: ExtensionAPI): void {
	let latest: ExtensionContext | undefined;
	let settings = readSettings().settings.usage;
	/** The tasks whose cost this agent has warned of. */
	const warned = new Set<string>();

	pi.on("session_start", (_event, ctx) => {
		latest = ctx;
		settings = readSettings().settings.usage;
	});
	pi.on("session_shutdown", () => {
		latest = undefined;
	});

	onLimitsLearned((before, after) => {
		const now = Date.now();
		for (const window of latest ? windowsThatPassed(before, after, settings.warnAt, now) : []) {
			const { title, body } = limitWarning(accountNameOf(after.provider) ?? after.provider, window, now);
			latest?.ui.notify(body ? `${title}. ${body}` : title, "warning");
			const place = castermPlace();
			if (!place) continue;
			new CastermApi(place.socket)
				.request<void>("notify", { title, body, pane: place.pane })
				.catch((error: Error) => log("usage", `Casterm did not show a warning: ${error.message}`));
		}
	});

	pi.on("agent_settled", async (_event, ctx) => {
		const most = settings.warnTaskSpend;
		const task = taskSession.current();
		const provider = limitsModel(ctx)?.provider;
		if (most === undefined || !task || !provider || warned.has(task.id)) return;
		const accountOf = usageAccounts();
		if (!accountOf(provider).isPaid) return;
		await fileUsageSource().count();
		const history = new UsageHistory();
		try {
			const spent = paidFor(history, task, (id) => accountOf(id).isPaid);
			if (spent < most) return;
			warned.add(task.id);
			latest?.ui.notify(
				`The task ${task.id} has cost ${money(spent)} by API key so far, more than the ${money(most)} you set.`,
				"warning",
			);
		} finally {
			history.close();
		}
	});
}
