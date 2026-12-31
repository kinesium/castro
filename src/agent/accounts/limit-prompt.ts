// The limit prompt (the spec's "Providers and accounts"): a run holds at a limit until its reset (../hold.ts), but an
// account whose credit ran out gets none back with time, and your settings may have no run hold at a limit. There
// Castro opens the /model picker as the run settles, headed by what ran out. A model you pick carries the work on: the
// session moves to it and a message saying so starts its next run, or past the size a switch hands off at, a continued
// session on the new account does, its handoff written by that account, since the spent one cannot answer. Esc leaves
// the session stopped. The picker waits on you once the run has settled, as /model's does, so a session that quits or
// is stopped meanwhile is never held up by it.
// While a run holds at a limit, /model opens the same picker, and what you pick has the run go on with it at once.
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { log } from "../../log.ts";
import { isLimited, readProviderLimits } from "../../usage/limit-windows.ts";
import { carryOn, handOffAfterLimit, handoffUnderWay, switchHandsOff } from "../handoff.ts";
import { currentHold } from "../hold.ts";
import { askWithComponent } from "../own-overlays.ts";
import type { Model } from "../routed-model.ts";
import type { AccountsRuntime } from "./accounts-extension.ts";
import { type Failure, type Hit, lastFailure } from "./failures.ts";
import { makeDefault, openModelPicker, type PickerOptions, rowsOf } from "./model-command.ts";
import type { ModelRow } from "./model-rows.ts";
import { setModelOnceKnown } from "./set-model.ts";
import { chooseModel } from "./switching.ts";

type LimitFailure = Failure & { hit: Hit };

/** The model that carries the work on, and its account's name. */
interface Pick {
	model: Model;
	account: string;
	asDefault: boolean;
}

/** Whether the picker is open, which a limit hit meanwhile does not open again. */
let asking = false;

function say(ctx: ExtensionContext, message: string, level: "info" | "warning" = "info"): void {
	log("accounts", message);
	if (ctx.hasUI) ctx.ui.notify(message, level);
}

/** The limit the session's last answer failed at, if it did. */
function lastLimit(ctx: ExtensionContext): LimitFailure | undefined {
	const failure = lastFailure(ctx);
	return failure?.hit ? { ...failure, hit: failure.hit } : undefined;
}

/** What the picker shows for a limit: what ran out, and first the session's model on the next account that has room. */
function limitPicker(runtime: AccountsRuntime, ctx: ExtensionContext, { provider, hit }: LimitFailure): PickerOptions {
	// Any of the spent account's models, or only the one a limit binds.
	const isSpent = ({ model }: ModelRow<Model>) =>
		model.provider === provider && (hit.limit.model === undefined || model.id === hit.limit.model);
	const now = Date.now();
	const usable = rowsOf(runtime, ctx).filter(
		(row) => !isSpent(row) && !isLimited(readProviderLimits(row.model.provider), now),
	);
	return {
		title: `${hit.text}. Pick a model to carry the work on with.`,
		initial: (usable.find((row) => row.model.id === ctx.model?.id) ?? usable[0])?.model,
		showAll: true,
		spent: isSpent,
	};
}

/** What the picker shows as you open it while a run holds at a limit, which the model you pick has go on. */
export function pickerOnHold(runtime: AccountsRuntime, ctx: ExtensionContext): PickerOptions {
	const limit = currentHold()?.reason === "limit" ? lastLimit(ctx) : undefined;
	return limit ? { ...limitPicker(runtime, ctx, limit), cancel: "hold on" } : {};
}

/** Asks which model carries the work on; nothing when you close the picker. */
async function ask(runtime: AccountsRuntime, ctx: ExtensionContext, failure: LimitFailure): Promise<Pick | undefined> {
	const { text } = failure.hit;
	asking = true;
	try {
		const picked = await askWithComponent(text, () =>
			openModelPicker(runtime, ctx, {
				...limitPicker(runtime, ctx, failure),
				cancel: "leave the session stopped",
				asking: text,
			}),
		);
		return picked && { model: picked.row.model, account: picked.row.account.name, asDefault: picked.asDefault };
	} finally {
		asking = false;
	}
}

/**
 * Moves the session to the model picked and carries the work on there: by a message that starts its next run, or past
 * the size a switch hands off at, through a continued session on the new account.
 */
async function moveTo(
	runtime: AccountsRuntime,
	ctx: ExtensionContext,
	{ provider, hit }: LimitFailure,
	{ model, account, asDefault }: Pick,
): Promise<void> {
	const { pi } = runtime;
	// A message you sent meanwhile started a run, which the move waits for, as a switch chosen during a turn does.
	if (!ctx.isIdle() || handoffUnderWay()) {
		await chooseModel(pi, ctx, model, account);
		return;
	}
	const handsOff = model.provider !== provider && switchHandsOff(ctx);
	const already = ctx.model?.provider === model.provider && ctx.model.id === model.id;
	if (!already && !(await setModelOnceKnown(pi, ctx.modelRegistry, model))) {
		say(ctx, `${account} could not take ${model.id}: it has no login here`, "warning");
		return;
	}
	if (asDefault) await makeDefault(runtime, ctx, model);
	if (handsOff && handOffAfterLimit(hit.text, account)) return;
	log("accounts", `carrying the work on with ${model.id} on ${account}`);
	carryOn(pi, { reason: "limit", limit: hit.text, account, isContinued: false });
}

/** Asks which model carries the work on, as a run settles whose account hit a limit it does not hold for. */
export function limitPrompt(runtime: AccountsRuntime): void {
	const answer = async (ctx: ExtensionContext) => {
		const limit = lastLimit(ctx);
		if (!limit || asking || !ctx.isIdle()) return;
		const pick = await ask(runtime, ctx, limit);
		if (pick) await moveTo(runtime, ctx, limit, pick);
		else log("accounts", "the limit prompt was closed; the session stays stopped");
	};

	runtime.pi.on("agent_settled", (event, ctx) => {
		// A handoff's own turn says what ran out as it fails, and the session goes on as it was.
		if (event.aborted || ctx.mode !== "tui" || handoffUnderWay() || !lastLimit(ctx)) return;
		// Once pi has settled, on a clean stack, as a handoff replaces the session.
		setImmediate(() => {
			answer(ctx).catch((error: Error) => say(ctx, `The limit prompt failed: ${error.message}`, "warning"));
		});
	});
}
