// What castro usage shows: the limit windows agents learned, which they share in files, and what the sessions used,
// counted as it opens and every minute after, so it can stay open beside the agents. It asks no provider, since only an
// agent has your logins.
import { mkdirSync, watch } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { countInBackground } from "../history/scan-in-background.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";
import { allProviderLimits, limitWindowsDir } from "./limit-windows.ts";
import { usageAccounts } from "./usage-accounts.ts";
import { UsageHistory, type UsageRow } from "./usage-history.ts";
import type { UsageEntry, UsageSource } from "./usage-view.ts";

const COUNTS_EVERY_MS = 60_000;

function usedSince(day: string, home: string): UsageRow[] {
	const history = new UsageHistory(home);
	try {
		return history.since(day);
	} finally {
		history.close();
	}
}

export interface FileUsageSource extends UsageSource {
	/** Counts what the sessions used since they were last counted. */
	count(): Promise<void>;
}

export function fileUsageSource(home: string = homedir()): FileUsageSource {
	const changed = new Set<() => void>();
	let isCounted = false;
	const accountOf = usageAccounts(home);
	const services = new Map(builtinProviders().map(({ id, name }) => [id, name]));
	const count = async () => {
		await countInBackground(home, join(castroAgentDir(home), "sessions"));
		isCounted = true;
		for (const listener of changed) listener();
	};
	return {
		entries: () =>
			allProviderLimits(home).map((limits): UsageEntry => {
				const { provider } = limits;
				const { name, service } = accountOf(provider);
				const shown = services.get(service) ?? service;
				return {
					provider,
					name: name === provider ? shown : name,
					...(name === provider ? {} : { service: shown }),
					limits,
					refreshing: false,
					current: false,
				};
			}),
		// What was counted before shows at once; the first time there is nothing yet.
		used: (since) => {
			const used = usedSince(since, home);
			return used.length > 0 || isCounted ? used : undefined;
		},
		accountOf,
		refresh: () => void count(),
		count,
		watch(listener) {
			changed.add(listener);
			mkdirSync(limitWindowsDir(home), { recursive: true });
			const watcher = watch(limitWindowsDir(home), { persistent: false }, listener);
			watcher.on("error", () => watcher.close());
			const again = setInterval(() => void count(), COUNTS_EVERY_MS);
			return () => {
				changed.delete(listener);
				watcher.close();
				clearInterval(again);
			};
		},
	};
}
