// The guard with a stand-in for rm, which only says what it was given: nothing here can delete anything.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { placeRmGuard, rmGuard } from "./rm-guard.ts";

const root = realpathSync(mkdtempSync(join(homedir(), "guarded-")));
const home = join(root, "ana");
const project = join(home, "projects", "shop");
for (const folder of ["Documents/letters", "projects/shop/dist", "projects/other", ".ssh", "scratch"])
	mkdirSync(join(home, folder), { recursive: true });
symlinkSync(join(home, "Documents"), join(project, "letters"));
const guard = join(root, "rm");
// The home of the tests is in the temporary folder, so another one counts as that.
writeFileSync(guard, rmGuard("echo deletes", ["/private/tmp"]), { mode: 0o755 });

const run = (script: string, cwd = project) => {
	const env = { HOME: home, PATH: `${root}:/usr/bin:/bin` };
	const { status, stdout, stderr } = spawnSync("/bin/sh", ["-c", script], { cwd, env, encoding: "utf8" });
	return status === 0 ? stdout.trim() : stderr.trim();
};

describe("an agent's rm", () => {
	it.each([
		["rm -rf ~", "is the home folder"],
		["rm -rf ~/", "is the home folder"],
		['rm -fr "$HOME/."', "is the home folder"],
		["rm -rf ~/*", "holds what is nowhere else"],
		['rm -r -f -- "$gone/"*', "is a folder at the top of the disk"],
		["rm -rf /", "is the whole disk"],
		["rm --recursive /Users", "is a folder"],
		["rm -Rf ../../Documents", "holds what is nowhere else"],
		["rm -rf letters/", "holds what is nowhere else"],
		["rm -rf dist ~/.ssh", "holds what is nowhere else"],
		["rm -rf ../../projects", "is the folder this runs in, or one around it"],
		['rm -rf "$PWD"', "is the folder this runs in, or one around it"],
		["rm -rf ../..", "is the home folder"],
		["rm -rf ../../..", "is a folder around the home folder"],
	])("leaves what %s names, and deletes nothing", (command, why) => {
		const said = run(command);
		expect(said).toContain(why);
		expect(said).toContain("Nothing was deleted");
	});

	it.each([
		["rm -rf dist", "deletes -rf dist"],
		["rm -rf ./dist node_modules", "deletes -rf ./dist node_modules"],
		["rm -rf ../other", "deletes -rf ../other"],
		["rm -rf ~/scratch ~/Documents/letters", `deletes -rf ${home}/scratch ${home}/Documents/letters`],
		["rm -rf letters", "deletes -rf letters"],
		["rm -f ~/Documents", `deletes -f ${home}/Documents`],
		["rm 'a file' -- -r", "deletes a file -- -r"],
		["cd /tmp && rm -rf /tmp/of-the-agents", "deletes -rf /tmp/of-the-agents"],
	])("deletes what %s names", (command, does) => {
		expect(run(command)).toBe(does);
	});

	it("is what a script finds too", () => {
		writeFileSync(join(project, "clean.sh"), 'for each in ~/scratch ~; do rm -rf "$each"; done\n');
		expect(run("sh clean.sh 2>&1; true").split("\n")).toEqual([
			`deletes -rf ${home}/scratch`,
			expect.stringContaining("is the home folder"),
		]);
	});

	it("is put in its place once, ready to run", () => {
		const agentDir = join(root, "agent");
		expect(placeRmGuard(agentDir)).toMatchObject({ ok: true, fixed: true });
		expect(placeRmGuard(agentDir)).toMatchObject({ ok: true, fixed: false });
		const file = join(agentDir, "bin", "rm");
		expect(readFileSync(file, "utf8")).toBe(rmGuard());
		expect(statSync(file).mode & 0o777).toBe(0o755);
	});
});
