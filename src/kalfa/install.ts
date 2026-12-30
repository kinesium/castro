// Installing kalfa's newest release (ADR-0031), checked against its build provenance as Castro's own are (ADR-0021), by
// the installer that comes in it, which keeps the release under ~/.local/share/kalfa/app and links it into
// ~/.local/bin. It runs on Castro's own Node, so your Mac needs none.
import { execFile, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { log as logToFile } from "../log.ts";
import type { ReleaseSource } from "../setup/castro-package.ts";
import { provenanceCheck } from "../setup/provenance-check.ts";
import { downloadChecked, latestRelease, type ReleaseOptions } from "../setup/releases.ts";
import { compareVersions } from "../setup/versions.ts";
import { kalfaAppDir } from "./program.ts";

const KALFA: ReleaseSource = {
	repository: "kinesium/kalfa",
	repositoryId: 1436280346,
	workflow: ".github/workflows/release.yml",
};
const INSTALLER = "install.sh";
/** The first release that is a package; the one before it is only a tag. */
const FIRST_PACKAGE = "0.2.0";

/** The version that kalfa's own installer put here, if any; a kalfa linked from a checkout is none of its. */
export function installedVersion(env: NodeJS.ProcessEnv = process.env): string | undefined {
	try {
		const { version } = JSON.parse(readFileSync(join(kalfaAppDir(env), "current", "package.json"), "utf8"));
		return typeof version === "string" ? version : undefined;
	} catch {
		return undefined;
	}
}

export interface KalfaInstall {
	version: string;
	/** Whether it was not here before. */
	isNew: boolean;
}

/** Installs the newest release unless it is here already. */
export async function installKalfa(
	check: typeof provenanceCheck = provenanceCheck,
	options: ReleaseOptions = {},
): Promise<KalfaInstall> {
	const env = options.env ?? process.env;
	const release = await latestRelease(KALFA, options);
	if (!release || compareVersions(release.version, FIRST_PACKAGE) < 0) {
		throw new Error("kalfa has no release to install yet; /kalfa asks again any time");
	}
	const here = installedVersion(env);
	if (here && compareVersions(release.version, here) <= 0) return { version: here, isNew: false };
	const file = `kalfa-${release.version}.tar.gz`;
	const { path, dir, dispose } = await downloadChecked(KALFA, release, file, await check(), options);
	try {
		const tar = spawnSync("/usr/bin/tar", ["-xzf", path, "-C", dir, `./${INSTALLER}`], { encoding: "utf8" });
		if (tar.status !== 0) throw new Error(`${file} holds no ${INSTALLER}: ${tar.stderr.trim()}`);
		const installs = { ...env, KALFA_PACKAGE: path, KALFA_NODE: process.execPath };
		const { stdout } = await promisify(execFile)("/bin/sh", [join(dir, INSTALLER)], { env: installs });
		logToFile("kalfa", `installed ${release.version}, whose build provenance holds: ${stdout.trim().split("\n")[0]}`);
	} finally {
		dispose();
	}
	return { version: release.version, isNew: true };
}
