// castro sessions: the orchestrator, full screen in any terminal; with --list, one line per open session.
import { log } from "../log.ts";
import { goToSession, outsideCasterm, sessionActions } from "../sessions/actions.ts";
import { confirmOpenSessions, openSessions } from "../sessions/open-sessions.ts";
import { listLines } from "../sessions/overview.ts";
import { SessionsView } from "../sessions/sessions-view.ts";
import { fileSessionsSource } from "../sessions/source.ts";
import { projectTasks } from "../sessions/task-start.ts";
import { loadTasks } from "../tasks/tasks.ts";
import { showFullScreen } from "./full-screen.ts";

const USAGE = "Usage: castro sessions [--list]";

export async function runSessions(args: string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h")) {
		console.log(
			`${USAGE}\n\nEvery open session, by workspace, with those waiting for you first, and the open tasks no session works on.\n  --list  one line per session and task, without the interactive screen`,
		);
		return;
	}
	const unknown = args.find((arg) => arg !== "--list");
	if (unknown) {
		console.error(`castro sessions: unknown option ${unknown}\n${USAGE}`);
		process.exitCode = 2;
		return;
	}
	if (args.includes("--list") || !process.stdin.isTTY || !process.stdout.isTTY) {
		await Promise.all([
			confirmOpenSessions(),
			loadTasks().catch((error: Error) => console.error(`castro sessions: the tasks are not known: ${error.message}`)),
		]);
		const lines = listLines(openSessions(), projectTasks());
		console.log(lines.length > 0 ? lines.join("\n") : "No open sessions.");
		return;
	}
	await showSessions();
}

/** The orchestrator, full screen, until you quit it or go to a session. */
async function showSessions(): Promise<void> {
	let printed: string | undefined;
	const actions = sessionActions(
		async (record) => {
			const went = await goToSession(record);
			if (went.there) return { close: true };
			if (!record.casterm) {
				// Outside Casterm there is no pane to go to: what resumes it is printed as you leave, to copy.
				printed = outsideCasterm(record);
				return { close: true };
			}
			return { close: false, said: went.said };
		},
		(started) => {
			// Outside Casterm, the command that starts the agent is printed as you leave, to copy.
			printed = started.said;
			return { close: true };
		},
	);
	log("sessions", "opened the orchestrator");
	await showFullScreen("sessions", (screen) => new SessionsView({ ...screen, source: fileSessionsSource(), actions }));
	if (printed) console.log(printed);
}
