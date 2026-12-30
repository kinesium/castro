// Where Castro's sockets go: beside the files they belong to in ~/.castro, or, where a long home folder would take a
// socket's path past the system's limit, in a folder under /tmp that only you can open.
import { lstatSync, mkdirSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";

/** macOS's limit on a socket's path, less its terminating zero; Linux's is four longer. */
const MAX_SOCKET_PATH = 103;

/** The folder for sockets whose path would be too long in your home folder. */
function shortSocketDir(): string {
	return `/tmp/castro-${userInfo().uid}`;
}

/** A socket's path in a folder, or in the short socket folder when it would be too long there. */
export function socketPath(dir: string, name: string): string {
	const path = join(dir, name);
	return path.length > MAX_SOCKET_PATH ? join(shortSocketDir(), name) : path;
}

/** Creates a socket's folder for this user alone; the one under /tmp is checked to be this user's own. */
export function ensureSocketDir(dir: string): void {
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	if (!dir.startsWith("/tmp/")) return;
	const { uid, mode } = lstatSync(dir);
	if (uid !== userInfo().uid || (mode & 0o777) !== 0o700)
		throw new Error(`${dir} is not a folder only you can open, so Castro does not use it`);
}
