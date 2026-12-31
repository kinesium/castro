// Writing one setting into ~/.castro/config.toml, which is yours to edit too: only its line changes, and every other one,
// your comments included, stays as you wrote it.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { writeFileAtomically } from "./atomic-write.ts";
import { ensureSettingsFile, settingsFile } from "./settings.ts";

/** The text of a settings file with a setting in a table, its value as TOML writes it. */
export function withSetting(text: string, table: string, key: string, value: string): string {
	const lines = text.split("\n");
	const line = `${key} = ${value}`;
	const isHeader = (each: string) => /^\s*\[/.test(each);
	const start = lines.findIndex((each) => new RegExp(`^\\s*\\[\\s*${table}\\s*\\]`).test(each));
	if (start < 0) return `${text.replace(/\n*$/, "")}${text.trim() ? "\n\n" : ""}[${table}]\n${line}\n`;
	const after = lines.findIndex((each, at) => at > start && isHeader(each));
	const end = after < 0 ? lines.length : after;
	const at = (from: RegExp) => lines.findIndex((each, index) => index > start && index < end && from.test(each));
	const set = at(new RegExp(`^\\s*${key}\\s*=`));
	if (set >= 0) lines[set] = line;
	else {
		// Below what says what it is, where the file still has that.
		const commented = at(new RegExp(`^#\\s*${key}\\s*=`));
		lines.splice((commented < 0 ? start : commented) + 1, 0, line);
	}
	return lines.join("\n");
}

export function writeSetting(table: string, key: string, value: string, home = homedir()): void {
	ensureSettingsFile(home);
	const file = settingsFile(home);
	writeFileAtomically(file, withSetting(readFileSync(file, "utf8"), table, key, value));
}
