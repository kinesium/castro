import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { servesAcp } from "./environment.ts";

/** Whether you work in the session, in a terminal or in an ACP client, rather than a script running pi's other modes. */
export function attended(ctx: Pick<ExtensionContext, "mode">): boolean {
	return ctx.mode === "tui" || servesAcp;
}
