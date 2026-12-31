import { describe, expect, it } from "vitest";
import { castroHelp } from "./help.ts";

// The Commands section of pi's help as it was when this test was written, as pi prints it under the name castro.
const piHelp = `castro - AI coding assistant with read, bash, edit, write tools

Commands:
  castro install <source> [-l]     Install extension source and add to settings
  castro update [source|self|pi]   Update pi, extensions, or model catalogs
  castro list                      List installed extensions from settings
  castro <command> --help          Show help for install/remove/uninstall/update/list/config/auth/mcp

Options:`;

describe("castroHelp", () => {
	it("puts Castro's update and rollback where pi's update was, aligned with pi's commands", () => {
		const help = castroHelp(piHelp);
		expect(help).toContain(
			"  castro update [source|self]      Update Castro, extensions, or model catalogs (--from <folder> installs a local build)\n" +
				"  castro rollback                  Return to the version of Castro that was current before the last update or rollback\n" +
				"  castro import [--list|--yes]     Bring over what you choose from your pi and Claude Code setups\n" +
				"  castro sessions [--list]         Every open session, those waiting for you first, and every open task: go to a session, stop or message it, or start an agent on a task\n" +
				"  castro history [--all] <words>   Search what this project's sessions said and ran, or with --all every project's, and how to resume each\n" +
				"  castro usage [--list]            Your subscriptions' limit windows, and what your sessions used by day and week, project, task, account and model\n" +
				"  castro note [--general] [<text>] Keep a note for this project, or for every one; without text, write it in your $EDITOR\n" +
				"  castro kalfa                     How agents work: which parts of kalfa they have for tasks, notes, rules and memory, or none\n" +
				"  castro doctor                    Check pi's search tools, the session history and kalfa, and fix what drifted",
		);
		expect(help).not.toContain("Update pi,");
		expect(help).toContain(
			"Show help for install/remove/uninstall/update/rollback/import/sessions/history/usage/note/kalfa/doctor/list/config/auth/mcp",
		);
		expect(help).toContain("  castro list                      List installed extensions");
	});

	it("leaves anything else alone", () => {
		expect(castroHelp("Usage: castro update --help")).toBeUndefined();
	});
});
