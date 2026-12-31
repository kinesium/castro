// /usage in the agent: the limit windows of every subscription account you are logged in to, whatever the provider, by
// the account's name, over the agent's transcript, asked afresh from each provider's usage endpoint as it opens, and
// what all your sessions used lately. An account the folder's list does not name shows what other agents learned, since
// no agent here uses its login.
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { countInBackground } from "../history/scan-in-background.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";
import { readProviderLimits } from "../usage/limit-windows.ts";
import { usageAccounts } from "../usage/usage-accounts.ts";
import { type AskOutcome, USAGE_ENDPOINTS } from "../usage/usage-endpoints.ts";
import { UsageHistory, type UsageRow } from "../usage/usage-history.ts";
import { type UsageEntry, type UsageSource, UsageView, usageLines } from "../usage/usage-view.ts";
import { accountNameOf, knownAccounts, serviceOf } from "./accounts/known-accounts.ts";
import { rising, SHEET, sheetHeight, sheetPaint, showOwnOverlay } from "./own-overlays.ts";
import { limitsModel } from "./routed-model.ts";
import { isRefreshing, onLimitWindowsChange, refreshUsage, subscriptionProviders } from "./usage-tracking.ts";

/** How old the numbers of a subscription may be before the view asks its provider again. */
const VIEW_STALE_MS = 60_000;

function time(at: number): string {
	const date = new Date(at);
	return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

/** Why a subscription's numbers are missing or old, from what asking its provider, by its name, came to. */
function noteOf(name: string, provider: string, outcome: AskOutcome | undefined): UsageEntry["note"] {
	const known = readProviderLimits(provider);
	if (!USAGE_ENDPOINTS[serviceOf(provider)]) {
		return known?.windows.length
			? { text: `From ${name}'s responses; Castro cannot ask ${name} for them.`, error: false }
			: { text: `Castro cannot ask ${name} for its usage; its responses tell none yet.`, error: false };
	}
	if (!outcome || outcome.learned) return undefined;
	switch (outcome.why) {
		case "refused":
		case "failed":
			return { text: outcome.error, error: true };
		case "quiet":
			return known?.quietUntil
				? { text: `${name} refused or failed lately; Castro asks again at ${time(known.quietUntil)}.`, error: false }
				: undefined;
		case "no login":
			return { text: `This login cannot ask ${name} for its usage.`, error: false };
		case "nothing":
			return { text: `${name} answered without any limit windows.`, error: false };
		default:
			return undefined;
	}
}

/** The subscription accounts the folder's list does not name, whose logins no agent here uses. */
function unlistedSubscriptions(): { provider: string; name: string; service: string }[] {
	return knownAccounts()
		.filter((account) => !account.usable && account.kind === "subscription")
		.filter((account) => account.source === "key" || account.credential !== undefined)
		.map((account) => ({ provider: account.id, name: account.name, service: account.serviceName }));
}

/** Counts what the sessions used since they were last counted. */
function count(): Promise<void> {
	const home = homedir();
	return countInBackground(home, join(castroAgentDir(home), "sessions"));
}

function usedSince(day: string): UsageRow[] {
	const history = new UsageHistory();
	try {
		return history.since(day);
	} finally {
		history.close();
	}
}

/** The subscriptions you are logged in to, as the view shows them, asking their providers when told to. */
function agentUsageSource(ctx: ExtensionContext): UsageSource {
	const outcomes = new Map<string, AskOutcome>();
	const changed = new Set<() => void>();
	let isCounted = false;
	const tell = () => {
		for (const listener of changed) listener();
	};
	return {
		entries: () => {
			const current = limitsModel(ctx)?.provider;
			const usable = subscriptionProviders(ctx).map((provider): UsageEntry => {
				const service = ctx.modelRegistry.getProviderDisplayName(serviceOf(provider));
				const account = accountNameOf(provider);
				return {
					provider,
					name: account ?? service,
					service: account ? service : undefined,
					limits: readProviderLimits(provider),
					refreshing: isRefreshing(provider),
					note: noteOf(service, provider, outcomes.get(provider)),
					current: provider === current,
				};
			});
			const unlisted = unlistedSubscriptions().map(
				({ provider, name, service }): UsageEntry => ({
					provider,
					name,
					service,
					limits: readProviderLimits(provider),
					refreshing: false,
					note: {
						text: `This folder's list does not name ${name}, so no agent here asks ${service}; these are what other agents learned.`,
						error: false,
					},
					current: false,
				}),
			);
			return [...usable, ...unlisted];
		},
		// What was counted before shows at once, and the first time there is nothing yet.
		used: (since) => {
			const used = usedSince(since);
			return used.length > 0 || isCounted ? used : undefined;
		},
		accountOf: usageAccounts(),
		refresh: (force) => {
			void count().then(() => {
				isCounted = true;
				tell();
			});
			for (const provider of subscriptionProviders(ctx)) {
				const asked = refreshUsage(ctx, provider, force ? 0 : VIEW_STALE_MS);
				void asked.then((outcome) => {
					if (outcome.learned || outcome.why !== "fresh") outcomes.set(provider, outcome);
					tell();
				});
			}
			tell();
		},
		watch: (listener) => {
			changed.add(listener);
			const stop = onLimitWindowsChange(listener);
			return () => {
				changed.delete(listener);
				stop();
			};
		},
	};
}

export function usageCommand(pi: ExtensionAPI): void {
	pi.registerCommand("usage", {
		description: "Your subscriptions' limit windows, and what your sessions used by day, project, task and model",
		handler: async (_args, ctx) => {
			const source = agentUsageSource(ctx);
			if (ctx.mode !== "tui") {
				const asked = subscriptionProviders(ctx).map((provider) => refreshUsage(ctx, provider, VIEW_STALE_MS));
				await Promise.all([count(), ...asked]);
				ctx.ui.notify(usageLines(source, Date.now()).join("\n"), "info");
				return;
			}
			await showOwnOverlay(() =>
				ctx.ui.custom<void>(
					(tui, _theme, _keybindings, done) =>
						rising(
							tui,
							new UsageView({
								source,
								paint: sheetPaint,
								requestRender: () => tui.requestRender(),
								close: () => done(),
								height: () => sheetHeight(tui.terminal.rows, 10),
							}),
						),
					SHEET,
				),
			);
		},
	});
}
