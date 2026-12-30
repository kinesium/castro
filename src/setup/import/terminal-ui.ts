// The checklist of castro import, before any session starts.
import { show } from "../../tui/before-session.ts";
import { ImportChecklist } from "./checklist.ts";
import type { ImportItem, ImportPlan } from "./model.ts";

/** The checklist; the ticked items, or undefined when cancelled. */
export function chooseImports(plan: ImportPlan): Promise<ImportItem[] | undefined> {
	return show(({ paint, height }, done) => new ImportChecklist(plan, { paint, height, done }));
}
