import { resolve } from "node:path";
import { styleText } from "node:util";
import { usesKalfa } from "../kalfa/choice.ts";
import { setUpForCastro } from "../kalfa/choosing.ts";
import { installedVersion, installKalfa } from "../kalfa/install.ts";
import { log as logToFile } from "../log.ts";
import { readCastroPackage, thisPackageDir } from "../setup/castro-package.ts";
import { installLayout, readCurrent, runtimeDir } from "../setup/install-layout.ts";
import { installVersion, rollback } from "../setup/installer.ts";
import { provenanceCheck } from "../setup/provenance-check.ts";
import { downloadRelease, latestRelease } from "../setup/releases.ts";
import { NODE } from "../setup/runtimes.ts";
import { installItself, isThisPackage, readInstallable } from "../setup/self-install.ts";
import { compareVersions } from "../setup/versions.ts";
import { includesCastro, parseUpdateArgs, piUpdateArgs } from "./update-args.ts";

const bold = (text: string) => styleText("bold", text, { stream: process.stdout });

export const UPDATE_HELP = () => `${bold("Usage:")}
  castro update [source|self] [--self|--extensions|--models|--all] [--extension <source>] [--from <folder>]
                [--approve|--no-approve] [--force]

Update Castro, installed packages, or model catalogs.
Castro updates to its newest release, checked against the build provenance CI published with it, and brings its own
pi and Node, so updating Castro updates them too. kalfa, where Castro installed it, comes to its newest release too.

${bold("Options:")}
  --self                  Update Castro only (default when no target is given)
  --extensions            Update installed packages only
  --models                Refresh model catalogs only
  --all                   Update Castro and installed packages
  --extension <source>    Update one package only
  --from <folder>         Install a local build of Castro, such as dist/castro, as a new version
  -a, --approve           Trust project-local files for this command
  -na, --no-approve       Ignore project-local files for this command
  --force                 Install the newest release even when it is no newer than yours, or a build again

${bold("Short forms:")}
  castro update                      Update Castro only
  castro update --all                Update Castro and all packages
  castro update --models             Refresh model catalogs only
  castro update <source>             Update one package
  castro update --from dist/castro   Install a local build

castro rollback returns to the version that was current before the last update or rollback.
`;

export const ROLLBACK_HELP = () => `${bold("Usage:")}
  castro rollback

Make the version of Castro that was current before the last update or rollback current again.
Running it twice returns to where you started.
`;

/**
 * Runs Castro's part of an update and returns pi's command line for the rest, which the caller hands to pi, since pi
 * ends the process when its command finishes.
 */
export async function runUpdate(args: readonly string[]): Promise<string[] | undefined> {
	const update = parseUpdateArgs(args);
	if (update.help) {
		process.stdout.write(UPDATE_HELP());
		return undefined;
	}
	if (update.error) {
		console.error(`castro update: ${update.error}`);
		console.error("Run castro update --help for its usage.");
		process.exitCode = 1;
		return undefined;
	}
	if (update.target.type === "pi") {
		console.error("pi comes with Castro, at the version each release was tested on; castro update updates both.");
		process.exitCode = 1;
		return undefined;
	}
	if (includesCastro(update.target)) {
		try {
			await updateCastro(update.from, update.force);
			if (update.from === undefined) await updateKalfa();
			if (update.defaulted) console.log("Packages were skipped; castro update --extensions updates them.");
		} catch (error) {
			console.error(`castro update: ${(error as Error).message}`);
			process.exitCode = 1;
		}
	}
	return piUpdateArgs(update);
}

/**
 * Installs a package, or the newest release, which always installs itself: this package with this code, and any other
 * by running its own installer, which reads its files with the code that came with them (ADR-0026).
 */
async function updateCastro(from: string | undefined, force: boolean): Promise<void> {
	const log = (line: string) => console.log(line);
	if (from === undefined) {
		await updateFromRelease(force, log);
		return;
	}
	const dir = resolve(from);
	if (isThisPackage(dir)) {
		await installVersion(installLayout(), readCastroPackage(dir), { force, log });
		return;
	}
	await installItself(readInstallable(dir), { force, nodeDir: runtimeDir(installLayout(), NODE), log });
}

/**
 * Installs the newest release when it is newer than the current version, or whatever it is with --force, once its
 * package matches the build provenance published beside it (ADR-0021), with its own installer (ADR-0026).
 */
async function updateFromRelease(force: boolean, log: (line: string) => void): Promise<void> {
	const layout = installLayout();
	const running = readCastroPackage(thisPackageDir());
	if (!running.releases) {
		throw new Error(
			"This build of Castro names nowhere to update from; castro update --from <folder> installs a build.",
		);
	}
	const current = readCurrent(layout) ?? running.build;
	const latest = await latestRelease(running.releases);
	if (!latest) {
		log(`Castro has no releases yet; ${current} stays current.`);
		return;
	}
	if (!force && compareVersions(latest.version, current) <= 0) {
		const message =
			current === latest.version
				? `Castro ${current} is the newest release.`
				: `Castro ${current} is as new as the newest release, ${latest.version}, or newer; castro update --force installs that release.`;
		logToFile("update", `checked the releases: ${message}`);
		log(message);
		return;
	}
	const downloaded = await downloadRelease(running.releases, latest, await provenanceCheck(), { log });
	try {
		logToFile("update", `verified the build provenance of release ${latest.tag} of ${running.releases.repository}`);
		await installItself(downloaded.pkg, { force, nodeDir: runtimeDir(layout, NODE), log });
	} finally {
		downloaded.dispose();
	}
}

/** Brings kalfa to its newest release too, where you use it and its own installer put it here. */
async function updateKalfa(): Promise<void> {
	if (!usesKalfa() || !installedVersion()) return;
	const { version, isNew } = await installKalfa();
	if (isNew) await setUpForCastro();
	console.log(isNew ? `Installed kalfa ${version}.` : `kalfa ${version} is the newest release.`);
}

export async function runRollback(args: readonly string[]): Promise<void> {
	if (args.includes("--help") || args.includes("-h")) {
		process.stdout.write(ROLLBACK_HELP());
		return;
	}
	if (args.length > 0) {
		console.error(`castro rollback takes no arguments, not ${args.join(" ")}`);
		process.exitCode = 1;
		return;
	}
	try {
		await rollback(installLayout(), { log: (line) => console.log(line) });
	} catch (error) {
		console.error(`castro rollback: ${(error as Error).message}`);
		process.exitCode = 1;
	}
}
