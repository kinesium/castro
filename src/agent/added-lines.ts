// What Castro adds to the end of a message of yours, each on a line of its own: what you reverted in review, and then
// where you are in the editor. Whatever shows the message, or names a session by it, keeps to what you wrote.
import { trailingLocationLine } from "./location-line.ts";

export const REVERTED_PREFIX = "Reverted in review: ";

export interface MessageParts {
	/** What you wrote yourself. */
	own: string;
	/** What you reverted since the message before it, without the words that begin its line. */
	reverted?: string;
	/** Where you were in the editor, as its whole line. */
	location?: string;
}

export function messageParts(text: string): MessageParts {
	const location = trailingLocationLine(text);
	const rest = location ? text.slice(0, -location.length).trimEnd() : text;
	const start = rest.lastIndexOf(`\n\n${REVERTED_PREFIX}`);
	const line = start === -1 ? "" : rest.slice(start + 2);
	if (!line || line.includes("\n")) return { own: rest, location };
	return { own: rest.slice(0, start).trimEnd(), reverted: line.slice(REVERTED_PREFIX.length), location };
}
