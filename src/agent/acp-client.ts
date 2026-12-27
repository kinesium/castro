// How the agent of an ACP client's session reaches castro acp, which speaks to the client (src/acp/messages.ts).
import type { ExtensionContext, ExtensionUIContext } from "@earendil-works/pi-coding-agent";
import { ACP_STATUS, type AcpAnswer, type AcpReport, type AcpRequest, requestPlaceholder } from "../acp/messages.ts";

export function reportToClient(ui: Pick<ExtensionUIContext, "setStatus">, report: AcpReport): void {
	ui.setStatus(ACP_STATUS, JSON.stringify(report));
}

/**
 * Asks you something through the client, with what it asks in words, which the orchestrator shows. Resolves with
 * nothing once you left it without an answer or the call stopped.
 */
export async function askClient(
	ctx: ExtensionContext,
	asking: string,
	request: AcpRequest,
	signal: AbortSignal | undefined,
): Promise<AcpAnswer | undefined> {
	const answer = await ctx.ui.input(asking, requestPlaceholder(request), { signal });
	return answer === undefined ? undefined : (JSON.parse(answer) as AcpAnswer);
}
