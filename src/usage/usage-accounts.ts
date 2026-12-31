// The accounts the usage history names by pi's ids of their providers: what you call each, and whether its use is paid
// by the token. One you logged out of is known by its id alone.
import { homedir } from "node:os";
import { storedKinds } from "../accounts/credentials.ts";
import { type Registry, readRegistry } from "../accounts/registry.ts";
import { log } from "../log.ts";
import { castroAgentDir } from "../setup/agent-dir.ts";
import { readProviderLimits } from "./limit-windows.ts";
import { SUBSCRIPTION_KEY_SERVICES } from "./usage-endpoints.ts";
import type { UsageAccount } from "./usage-table.ts";

export function usageAccounts(home: string = homedir()): (provider: string) => UsageAccount {
	const kinds = storedKinds(castroAgentDir(home));
	let registry: Registry = { accounts: [], retired: [] };
	try {
		registry = readRegistry(home) ?? registry;
	} catch (error) {
		log("usage", `the accounts cannot be read: ${(error as Error).message}`, home);
	}
	return (id) => {
		const account = registry.accounts.find((each) => each.id === id);
		const service = account?.provider ?? id.replace(/-(env|\d+)$/, "");
		// A key from the environment or models.json is stored nowhere, and a subscription tells its limits.
		const isUnstoredKey = !kinds.has(id) && !registry.retired.includes(id) && !readProviderLimits(id, home);
		const isPaid = (kinds.get(id) === "api_key" || isUnstoredKey) && !SUBSCRIPTION_KEY_SERVICES.has(service);
		return { name: account?.name ?? id, service, isPaid };
	};
}
