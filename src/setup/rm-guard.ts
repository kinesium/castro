// The rm that an agent's commands find before the system's, since pi puts its bin folder first on their PATH: it leaves
// your home folder, the disk and what lies at the top of both alone, whatever the command, and a script finds it as
// well. Castro runs commands without asking, and one empty variable in rm -rf "$folder"/* is enough. It looks before
// anything is deleted, and only at whole folders; a command that names /bin/rm, or deletes in another way, goes past it.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Finding } from "./search-tools.ts";

/** Folders of a home that hold what is nowhere else. */
const KEPT = [
	...[
		"Applications",
		"Desktop",
		"Documents",
		"Downloads",
		"Library",
		"Movies",
		"Music",
		"Pictures",
		"Public",
		"Videos",
	],
	...[".castro", ".claude", ".config", ".gnupg", ".local", ".ssh"],
];

/** Where whoever made a folder also takes it away, often from inside it. */
const TEMPORARY = ["/private/tmp", "/private/var/folders", "/tmp", "/var/tmp"];

/** The guard as a script for sh, before the program that deletes. */
export function rmGuard(program = "/bin/rm", temporary = TEMPORARY): string {
	return `#!/bin/sh
# Written by Castro (src/setup/rm-guard.ts). It keeps an agent from deleting your home folder, the disk, and what lies at
# the top of both, and runs rm for everything else.
whole=
for word in "$@"; do
	case $word in
	--) break ;;
	--recursive | -[!-]*[rR]* | -[rR]*) whole=1 ;;
	esac
done
[ "$whole" ] || exec ${program} "$@"

leave() {
	echo "rm: $1 is $2, which Castro leaves to the user. Nothing was deleted; name what is meant inside it." >&2
	exit 1
}
home=$(cd "$HOME" 2>/dev/null && pwd -P)
here=$(pwd -P)
options=1
for word in "$@"; do
	if [ "$options" ]; then
		case $word in
		--) options= && continue ;;
		-*) continue ;;
		esac
	fi
	# Of a link without a slash behind it rm takes away the link alone.
	[ -L "$word" ] && [ "\${word%/}" = "$word" ] && continue
	folder=$(cd -- "$word" 2>/dev/null && pwd -P) || continue
	case $folder in
	/) leave "$word" "the whole disk" ;;
	"$home") leave "$word" "the home folder" ;;
	esac
	case "$home/" in "$folder"/*) leave "$word" "a folder around the home folder" ;; esac
	case \${folder%/*} in
	"" | /Library | /System | /Users | /Volumes | /home | /opt | /private | /usr | /var) leave "$word" "a folder at the top of the disk" ;;
	"$home")
		case \${folder##*/} in
		${KEPT.join(" | ")}) leave "$word" "a folder of the home folder that holds what is nowhere else" ;;
		esac
		;;
	esac
	case $folder in
	${temporary.map((folder) => `${folder}/*`).join(" | ")}) continue ;;
	esac
	case "$here/" in "$folder"/*) leave "$word" "the folder this runs in, or one around it" ;; esac
done
exec ${program} "$@"
`;
}

/** Puts the guard where an agent's commands find it, unless it is there as this version has it. */
export function placeRmGuard(agentDir: string): Finding {
	const [bin, script] = [join(agentDir, "bin"), rmGuard()];
	const file = join(bin, "rm");
	const message = "it leaves your home folder and the disk alone";
	try {
		if (readFileSync(file, "utf8") === script) return { ok: true, fixed: false, message };
	} catch {}
	try {
		mkdirSync(bin, { recursive: true });
		// Ready to run before it has its name, so no command finds half of it.
		const staged = join(bin, `.rm-${process.pid}`);
		writeFileSync(staged, script);
		chmodSync(staged, 0o755);
		renameSync(staged, file);
		return { ok: true, fixed: true, message: `guarded, so that ${message}` };
	} catch (error) {
		return { ok: false, fixed: false, message: `it is not guarded: ${(error as Error).message}` };
	}
}
