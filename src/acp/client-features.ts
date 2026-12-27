// What the ACP client can show and ask, as it says when it connects, which decides how Castro shows what it does there.
import type { ClientCapabilities, InitializeRequest } from "@agentclientprotocol/sdk";

export interface ClientFeatures {
	/** The client's name, as Zed. */
	name: string;
	/** Whether it asks questions in forms. */
	forms: boolean;
	/** Whether it shows notices, which are no part of the conversation. */
	notices: boolean;
	/** Whether it shows where a session's context was renewed. */
	compaction: boolean;
	/**
	 * Whether it shows a command's output in a terminal, sent in the _meta of its call, as Zed and the clients that
	 * follow it do.
	 */
	terminals: boolean;
	/** Whether it can run castro acp in a terminal to log in. */
	terminalLogin: boolean;
}

export function clientFeatures(request: Pick<InitializeRequest, "clientCapabilities" | "clientInfo">): ClientFeatures {
	const { clientInfo } = request;
	const can: ClientCapabilities = request.clientCapabilities ?? {};
	return {
		name: clientInfo?.title || clientInfo?.name || "an ACP client",
		forms: !!can.elicitation?.form,
		notices: !!can.session?.notices,
		compaction: !!can.session?.compaction,
		terminals: can._meta?.terminal_output === true,
		terminalLogin: can.auth?.terminal === true,
	};
}
