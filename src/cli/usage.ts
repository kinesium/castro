// castro usage: the limit windows of your subscriptions, and what your sessions used by day and week, project, task,
// account and model, full screen in any terminal; with --list, a line for each subscription and one for what was used.
import { fileUsageSource } from "../usage/usage-source.ts";
import { UsageView, usageLines } from "../usage/usage-view.ts";
import { showFullScreen } from "./full-screen.ts";

const USAGE = "Usage: castro usage [--list]";

export async function runUsage(args: string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(
			`${USAGE}\n\nThe limit windows of your subscriptions, as agents learned them, and what your sessions used of each model, at the\nproviders' prices for their APIs: by day and week, and by project, task, account and model.\n  --list  a line for each subscription and one for what was used, without the interactive screen`,
		);
		return;
	}
	const unknown = args.find((arg) => arg !== "--list");
	if (unknown) {
		console.error(`castro usage: unknown option ${unknown}\n${USAGE}`);
		process.exitCode = 2;
		return;
	}
	const source = fileUsageSource();
	if (args.includes("--list") || !process.stdin.isTTY || !process.stdout.isTTY) {
		await source.count();
		console.log(usageLines(source, Date.now()).join("\n"));
		return;
	}
	await showFullScreen("usage", (screen) => new UsageView({ ...screen, source, asks: false }));
}
