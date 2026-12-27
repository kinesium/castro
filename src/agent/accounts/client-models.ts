// The models an ACP client offers for its session: those the /model picker lists, under each account the folder's list
// names, and choosing one as the picker does, which may hand the session off to another account.
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { ModelGroup } from "../../acp/messages.ts";
import type { AccountsRuntime } from "./accounts-extension.ts";
import { rowsOf, scopedFilter } from "./model-command.ts";
import { exactRow } from "./model-rows.ts";
import { chooseModel } from "./switching.ts";

let accounts: AccountsRuntime | undefined;

/** Has the client offer the models of these accounts, which the latest runtime's take the place of. */
export function offerModels(runtime: AccountsRuntime): void {
	accounts = runtime;
}

/** The models of each account, those in scope where some are, in an order that stays as the session moves. */
export function accountChoices(ctx: ExtensionContext): ModelGroup[] {
	const groups = new Map<string, ModelGroup>();
	const inScope = accounts && scopedFilter(accounts, ctx);
	const rows = accounts ? rowsOf(accounts, ctx, false) : [];
	for (const { model, account } of inScope ? rows.filter(inScope) : rows) {
		const group = groups.get(account.id) ?? { id: account.id, name: account.name, models: [] };
		group.models.push({ id: `${model.provider}/${model.id}`, name: model.name || model.id });
		groups.set(account.id, group);
	}
	return [...groups.values()];
}

/** Moves the session to the model a reference names, as anthropic/claude-opus-5-6. */
export async function chooseByReference(ctx: ExtensionContext, reference: string): Promise<void> {
	const row = accounts && exactRow(rowsOf(accounts, ctx), reference);
	if (!accounts || !row) {
		ctx.ui.notify(`No account of this folder's has the model ${reference}`, "warning");
		return;
	}
	await chooseModel(accounts.pi, ctx, row.model, row.account.name);
}
