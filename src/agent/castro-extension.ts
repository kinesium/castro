import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { CastermApi, castermPlace } from "../casterm/api.ts";
import { castermLanguages } from "../casterm/languages.ts";
import { reportToCasterm } from "../casterm/reporting.ts";
import { isScout } from "../scouts/send.ts";
import { askBeforeEditing, editAsker } from "./ask-before-editing.ts";
import { registerAskTool } from "./ask-tool.ts";
import { staysAwake } from "./awake.ts";
import { backgroundInterface } from "./background.ts";
import { takePackageNotices } from "./castro-package-installs.ts";
import { checkpointTurns } from "./checkpoint-turns.ts";
import { agentAndEditor } from "./editor.ts";
import { registerFileTools } from "./file-tools.ts";
import { handoffs, handoffUnderWay } from "./handoff.ts";
import { historyInterface } from "./history.ts";
import { runsThatHold } from "./hold.ts";
import { kalfaInterface } from "./kalfa.ts";
import { kalfaCommand } from "./kalfa-command.ts";
import { registerLanguageTools } from "./language-tools.ts";
import { castroLook } from "./look/extension.ts";
import { linkedMarkdown } from "./markdown.ts";
import { sessionMemory } from "./memory.ts";
import { openSession } from "./open-session.ts";
import { releaseNotice } from "./release-notice.ts";
import { restartCommands } from "./restart.ts";
import { reviewInterface } from "./review.ts";
import { scoutTool } from "./scout-tool.ts";
import { secondWriter } from "./second-writer.ts";
import { sessionsCommand } from "./sessions-command.ts";
import { tasksInterface } from "./tasks.ts";
import { usageCommand } from "./usage-command.ts";
import { trackUsage } from "./usage-tracking.ts";

/** Castro's code inside pi, written as an ordinary pi extension (ADR-0014). */
export function castroExtension(pi: ExtensionAPI): void {
	if (isScout()) {
		scoutInterface(pi);
		return;
	}
	reportToCasterm(pi);
	// First where the session is, which kalfa and the memory ask, and whose task the open session publishes. kalfa hears
	// a message as you typed it, before the handlers that add to it.
	tasksInterface(pi);
	kalfaInterface(pi, handoffUnderWay);
	kalfaCommand(pi);
	historyInterface(pi);
	sessionMemory(pi);
	openSession(pi);
	// After the task's handlers, as the session starts, since a turn's checkpoints record its task.
	checkpointTurns(pi);
	secondWriter(pi);
	trackUsage(pi);
	castroLook(pi);
	sessionsCommand(pi);
	usageCommand(pi);
	restartCommands(pi);
	backgroundInterface(pi);
	agentAndEditor(pi);
	linkedMarkdown(pi);
	registerFileTools(pi, editAsker);
	askBeforeEditing(pi);
	registerAskTool(pi);
	pi.registerTool(scoutTool(pi));
	// After the location line's, which its line goes before.
	reviewInterface(pi);
	// After the other handlers of a run's end, as the finishing dialog's, which leaves its question for the handoffs to
	// ask once they have decided, and of your messages, as the location line's, which a message held for the continued
	// session keeps.
	handoffs(pi);
	runsThatHold(pi);
	staysAwake(pi);
	releaseNotice(pi);
	packageNotices(pi);
}

/**
 * What a scout has of Castro: the editor's language servers, and that its account's limits are heard of. It is no
 * session of yours, so nothing says that it is there, and it learns nothing of your tasks and memory.
 */
function scoutInterface(pi: ExtensionAPI): void {
	trackUsage(pi);
	const casterm = castermPlace();
	if (casterm) registerLanguageTools(pi, castermLanguages(new CastermApi(casterm.socket)));
}

/** Says what Castro found as pi resolved the packages, when the session starts and after each reload. */
function packageNotices(pi: ExtensionAPI): void {
	pi.on("session_start", (_event, ctx) => {
		for (const { message, level } of takePackageNotices()) {
			if (ctx.mode === "tui") ctx.ui.notify(message, level);
			else console.error(message);
		}
	});
}
