// A Claude Code MCP server as pi's mcp.json has it. Both take the same fields and read some of them differently: Claude
// Code fills in ${NAME} and ${NAME:-default} in every text and takes the rest as it stands, while pi fills in ${NAME}
// and $NAME in env and headers alone, has no defaults, and runs a value there that starts with "!" as a command.
import { isJsonObject, type JsonObject } from "../json-file.ts";

const VARIABLE = /\$\{([A-Za-z_]\w*)(?::-[^}]*)?\}/;
const VARIABLE_WITH_DEFAULT = /\$\{([A-Za-z_]\w*):-[^}]*\}/;
const DOLLAR_OF_NO_VARIABLE = /\$(?!\{[A-Za-z_]\w*\})/g;

/** What to put in pi's mcp.json for the server, or why pi cannot run it. */
export function serverFromClaude(server: JsonObject): { config: JsonObject } | { why: string } {
	const why = whyLeftOut(server);
	if (why) return { why };
	const config = { ...server };
	for (const field of ["env", "headers"]) {
		const values = server[field];
		if (isJsonObject(values)) {
			config[field] = Object.fromEntries(Object.entries(values).map(([name, value]) => [name, asItStands(value)]));
		}
	}
	// Milliseconds in Claude Code, and seconds in pi.
	if (typeof server.timeout === "number") config.timeout = server.timeout / 1000;
	if (isJsonObject(server.oauth) && "scopes" in server.oauth) {
		const { scopes, ...oauth } = server.oauth;
		config.oauth = { ...oauth, scope: scopes };
	}
	return { config };
}

function whyLeftOut(server: JsonObject): string | undefined {
	if (server.type === "sse") {
		return "it uses SSE, which pi does not support; many servers also offer streamable HTTP, often at /mcp";
	}
	if (server.type === "ws") return "it uses WebSockets, which pi does not support";
	if (server.headersHelper !== undefined) {
		return 'a command makes its headers (headersHelper); pi takes one for each header, as "Authorization": "!command"';
	}
	for (const field of ["command", "args", "url"]) {
		const name = firstVariable(server[field], VARIABLE);
		if (name) return `\${${name}} is in its ${field}, and pi fills in variables only in env and headers`;
	}
	for (const field of ["env", "headers"]) {
		const name = firstVariable(server[field], VARIABLE_WITH_DEFAULT);
		if (name) return `\${${name}} has a default in its ${field}, and pi's variables have none`;
	}
	return undefined;
}

/** The name of the first variable in a text, or in the texts of a list or an object. */
function firstVariable(value: unknown, variable: RegExp): string | undefined {
	const texts = typeof value === "object" && value !== null ? Object.values(value) : [value];
	for (const text of texts) {
		const name = typeof text === "string" && variable.exec(text)?.[1];
		if (name) return name;
	}
	return undefined;
}

/** A value in which pi fills in what Claude Code would and takes the rest as it stands. */
function asItStands(value: unknown): unknown {
	if (typeof value !== "string") return value;
	const escaped = value.replace(DOLLAR_OF_NO_VARIABLE, "$$$$");
	return escaped.startsWith("!") ? `$${escaped}` : escaped;
}
