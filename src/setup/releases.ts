// Castro's releases on GitHub (ADR-0021), read through GitHub's web pages rather than its API, whose limit of 60
// requests an hour is shared by everyone behind one address and often used up: the redirect from releases/latest names
// the newest release, never a draft or a prerelease, and each release's files download from releases/download. GitHub
// also redirects from a repository's earlier names, which is followed.
// A release is installed only once its package matches the build provenance published beside it, and then by its own
// installer (ADR-0026).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetch } from "undici";
import type { ExpectedProvenance } from "./attestation.ts";
import type { ReleaseSource } from "./castro-package.ts";
import {
	download,
	downloadDispatcher,
	RETRY_DELAYS_MS,
	reason,
	TransientError,
	transientStatus,
	withRetries,
} from "./runtimes.ts";
import { type Installable, readInstallable } from "./self-install.ts";
import { parseVersion } from "./versions.ts";

/** GitHub's web, or a stand-in for it in tests. */
function githubUrl(env: NodeJS.ProcessEnv): string {
	return (env.CASTRO_RELEASES_URL ?? "https://github.com").replace(/\/+$/, "");
}

export interface Release {
	tag: string;
	version: string;
}

export interface ReleaseOptions {
	env?: NodeJS.ProcessEnv;
	signal?: AbortSignal;
	/** How long to wait before each try again of a request that failed on the way; RETRY_DELAYS_MS unless a test says. */
	retryDelaysMs?: readonly number[];
}

/** How many earlier names of a repository are followed to the one it has now. */
const MOST_NAMES = 5;

/** The newest release, or undefined when there is none yet. */
export async function latestRelease(source: ReleaseSource, options: ReleaseOptions = {}): Promise<Release | undefined> {
	const github = githubUrl(options.env ?? process.env);
	let page = `/${source.repository}/releases/latest`;
	for (let names = 0; names < MOST_NAMES; names++) {
		const next = await redirectOf(new URL(page, github), source, options);
		if (!/^\/[^/]+\/[^/]+\/releases\/latest$/.test(next)) return releaseAt(next, source);
		page = next;
	}
	throw new Error(`GitHub leads from one name of ${source.repository} to another without an end`);
}

/** The path GitHub redirects a page of releases to. */
async function redirectOf(page: URL, source: ReleaseSource, options: ReleaseOptions): Promise<string> {
	const response = await withRetries(async () => {
		let answer: Awaited<ReturnType<typeof fetch>>;
		try {
			answer = await fetch(page, {
				method: "HEAD",
				redirect: "manual",
				dispatcher: downloadDispatcher(),
				signal: options.signal ?? AbortSignal.timeout(30_000),
			});
		} catch (error) {
			const message = `Could not reach GitHub for the newest release of ${source.repository}: ${reason(error)}`;
			throw options.signal?.aborted ? new Error(message) : new TransientError(message);
		}
		if (transientStatus(answer.status)) {
			throw new TransientError(`GitHub answered ${answer.status} for the newest release of ${source.repository}`);
		}
		return answer;
	}, options.retryDelaysMs ?? RETRY_DELAYS_MS);
	// GitHub answers 404 for a repository it does not show, as a private one.
	if (response.status === 404) throw new Error(`GitHub shows no releases of ${source.repository}`);
	const location = response.headers.get("location");
	if (response.status < 300 || response.status >= 400 || !location) {
		throw new Error(`GitHub answered ${response.status} for the newest release of ${source.repository}`);
	}
	return new URL(location, page).pathname;
}

/** The release a page's path names, or undefined for the list of releases, where GitHub leads while there is none. */
function releaseAt(path: string, source: ReleaseSource): Release | undefined {
	const tag = /\/releases\/tag\/([^/?#]+)$/.exec(path)?.[1];
	if (!tag) return undefined;
	const decoded = decodeURIComponent(tag);
	const version = decoded.replace(/^v/, "");
	if (!parseVersion(version) || version.includes("+")) {
		throw new Error(`The newest release of ${source.repository} is ${decoded}, which names no version`);
	}
	return { tag: decoded, version };
}

/** The release's package file, named after its version, as build/release-pack.ts names it. */
export function releasePackageFile(version: string): string {
	return `castro-${version}.tar.gz`;
}

/** A file's build provenance, the Sigstore bundle the release workflow publishes beside it. */
export function provenanceOf(file: string): string {
	return `${file}.sigstore.json`;
}

export interface CheckedFile {
	path: string;
	/** The temporary folder it is in, with room for what comes out of it. */
	dir: string;
	/** Removes the folder. */
	dispose(): void;
}

export interface DownloadedRelease {
	/** What installing it needs, which its own installer does (ADR-0026). */
	pkg: Installable;
	/** Removes the downloaded files. */
	dispose(): void;
}

/** Throws unless a release's provenance proves what is expected of it, as verifyProvenance does. */
export type ProvenanceCheck = (bundle: unknown, expected: ExpectedProvenance) => void;

/** Downloads a file of a release, and checks it against the build provenance published beside it. */
export async function downloadChecked(
	source: ReleaseSource,
	release: Release,
	file: string,
	checkProvenance: ProvenanceCheck,
	options: ReleaseOptions & { log?: (line: string) => void } = {},
): Promise<CheckedFile> {
	const base = `${githubUrl(options.env ?? process.env)}/${source.repository}/releases/download/${encodeURIComponent(release.tag)}`;
	const dir = mkdtempSync(join(tmpdir(), "castro-release-"));
	const dispose = () => rmSync(dir, { recursive: true, force: true });
	try {
		const provenanceFile = provenanceOf(file);
		const path = join(dir, file);
		options.log?.(`Downloading ${base}/${file}`);
		await download(`${base}/${provenanceFile}`, join(dir, provenanceFile), options.retryDelaysMs);
		const sha256 = await download(`${base}/${file}`, path, options.retryDelaysMs);
		let provenance: unknown;
		try {
			provenance = JSON.parse(readFileSync(join(dir, provenanceFile), "utf8"));
		} catch (error) {
			throw new Error(`${provenanceFile} is not a Sigstore bundle: ${(error as Error).message}`);
		}
		checkProvenance(provenance, {
			repositoryId: source.repositoryId,
			workflow: source.workflow,
			ref: `refs/tags/${release.tag}`,
			subject: { name: file, sha256 },
		});
		options.log?.(
			`${file} is the one ${source.workflow} of ${source.repository} built and attested for ${release.tag}`,
		);
		return { path, dir, dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}

/**
 * Downloads a release, checks its package against its build provenance, and extracts it into a temporary folder, from
 * which its own installer installs it.
 */
export async function downloadRelease(
	source: ReleaseSource,
	release: Release,
	checkProvenance: ProvenanceCheck,
	options: ReleaseOptions & { log?: (line: string) => void } = {},
): Promise<DownloadedRelease> {
	const packageFile = releasePackageFile(release.version);
	const { path, dir, dispose } = await downloadChecked(source, release, packageFile, checkProvenance, options);
	try {
		const extracted = join(dir, "package");
		mkdirSync(extracted);
		const tar = spawnSync("/usr/bin/tar", ["-xzf", path, "-C", extracted], { encoding: "utf8" });
		if (tar.status !== 0)
			throw new Error(`Could not extract ${packageFile}: ${tar.stderr.trim() || tar.error?.message}`);
		const pkg = readInstallable(join(extracted, "castro"));
		if (pkg.build !== release.version) {
			throw new Error(`${packageFile} holds the build ${pkg.build}, not the release ${release.version}`);
		}
		return { pkg, dispose };
	} catch (error) {
		dispose();
		throw error;
	}
}
