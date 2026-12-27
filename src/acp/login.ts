// castro acp --login, which an ACP client runs in a terminal when no account is logged in: it asks for a provider, and
// pi's own login goes on from there, exiting once it is done.
import { createInterface } from "node:readline";

const COMMON = [
	{ id: "anthropic", name: "Anthropic, with a Claude subscription" },
	{ id: "openai-codex", name: "OpenAI, with a ChatGPT subscription" },
	{ id: "github-copilot", name: "GitHub Copilot" },
];

/** The provider an answer names, by its number or its id. */
export function chosenProvider(answer: string): string | undefined {
	const said = answer.trim();
	return /^\d+$/.test(said) ? COMMON[Number(said) - 1]?.id : said || undefined;
}

/** The command line of pi's that logs in to the provider you choose, or nothing when you leave without one. */
export async function loginArgs(): Promise<string[] | undefined> {
	console.log("Log Castro in to a model provider:\n");
	for (const [index, { name }] of COMMON.entries()) console.log(`  ${index + 1}  ${name}`);
	console.log("\nor name another, such as openrouter, to give its API key.\n");
	const lines = createInterface({ input: process.stdin, output: process.stdout });
	lines.prompt();
	for await (const line of lines) {
		const provider = chosenProvider(line);
		if (provider) return ["auth", "login", provider];
		lines.prompt();
	}
	// The client takes any other exit code than 0 for a login that did not happen.
	process.exitCode = 1;
	return undefined;
}
