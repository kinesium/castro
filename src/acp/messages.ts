// What castro acp and the castro it runs for each of its client's sessions say to each other beyond pi's RPC protocol
// (ADR-0031): the session's task, its models and how it hands off, and what asks you something in a form of the
// client's. It travels inside pi's own dialog messages, in order with pi's events on the one stream: what the agent
// reports is a status under a key of its own, and what it asks is an input dialog whose placeholder holds the request.

import type { Question } from "../tui/form.ts";

/** Set in the environment of a castro that castro acp runs for a session, to the name of its client, such as Zed. */
export const ACP_VARIABLE = "CASTRO_ACP_SESSION";
/** The key of the status that carries a report. */
export const ACP_STATUS = "castro-acp";
/** The command castro acp gives the agent what only Castro takes with, a JSON AcpOrder after it. */
export const ACP_COMMAND = "castro-acp";
/** What the placeholder of a dialog that carries a request starts with. */
const REQUEST_PREFIX = `${ACP_COMMAND}:`;

export interface PlanStep {
	text: string;
	done: boolean;
}

/** The models of one account, or of a provider that is none. */
export interface ModelGroup {
	id: string;
	name: string;
	models: { id: string; name: string }[];
}

/** What the session lets you choose, and what it has now. */
export interface Choices {
	accounts: ModelGroup[];
	/** The session's model, as anthropic/claude-opus-5-6. */
	model?: string;
	/** The thinking levels of its model, and the one it has. */
	levels: string[];
	level: string;
	asksBeforeEditing: boolean;
}

/** Something the agent reports of its session. */
export type AcpReport =
	| { report: "title"; title: string }
	/** The plan of the session's task, empty without one. */
	| { report: "plan"; steps: PlanStep[] }
	| { report: "choices"; choices: Choices }
	/** How full the context is, and what the session cost, where its account pays by use. */
	| { report: "usage"; used: number; size: number; cost?: number }
	/** The handoff's turn starts, whose answer is the handoff. */
	| { report: "handing-off"; from: string }
	/** The handoff ended, in a continued session or not, whose work goes on by itself when a message waited for it. */
	| { report: "handed-off"; continued: boolean; goesOn: boolean }
	/** pi left out what the project brings of its own, as nobody has said yet whether to trust it. */
	| { report: "untrusted" }
	/** What a file held as a write to it begins, or null for one not there yet. */
	| { report: "before-write"; toolCallId: string; text: string | null };

/** Your answer to a question: the labels you picked, or your own words. */
export interface GivenAnswer {
	picked: string[];
	own?: string;
}

/** Something the agent asks you through the client. */
export type AcpRequest =
	| { ask: "questions"; toolCallId: string; questions: Question[] }
	| { ask: "edit"; toolCallId: string; path: string; before: string | null; after: string };

/** What each request is answered with; one left without an answer is answered with nothing. */
export type AcpAnswer =
	| { answers: GivenAnswer[] }
	/** The client has no form for the questions, so the agent is to ask them in its answer instead. */
	| { inChat: true }
	| { accepted: true; always?: boolean }
	| { rejected: string };

/** An MCP server of the client's, as pi configures one. */
export type ClientMcpServer =
	{ command: string; args: string[]; env: Record<string, string> } | { url: string; headers: Record<string, string> };

/** Something castro acp has the agent do. */
export type AcpOrder =
	| { model: string }
	| { level: string }
	| { asks: boolean }
	/** Whether to trust the project from now on, which holds from the next start. */
	| { trust: boolean }
	| { mcpServers: Record<string, ClientMcpServer> };

export function requestPlaceholder(request: AcpRequest): string {
	return `${REQUEST_PREFIX}${JSON.stringify(request)}`;
}

/** The request a dialog's placeholder holds, if it is one of Castro's. */
export function requestOf(placeholder: string | undefined): AcpRequest | undefined {
	return placeholder?.startsWith(REQUEST_PREFIX)
		? (JSON.parse(placeholder.slice(REQUEST_PREFIX.length)) as AcpRequest)
		: undefined;
}
