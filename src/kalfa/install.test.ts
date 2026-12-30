// Installing kalfa from a stand-in for GitHub's web, with a package whose installer only says what it was given; the
// real one is installed in test/pi/kalfa.test.ts, and checking build provenance is attestation.ts's.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type ReleasesServer, startReleasesServer } from "../../test/support/releases-server.ts";
import type { ExpectedProvenance } from "../setup/attestation.ts";
import { installedVersion, installKalfa } from "./install.ts";

let root: string;
let server: ReleasesServer;

const INSTALLER = `#!/bin/sh
mkdir -p "$XDG_DATA_HOME/kalfa/app/current"
echo '{"version":"0.3.0"}' > "$XDG_DATA_HOME/kalfa/app/current/package.json"
echo "$KALFA_NODE" > "$XDG_DATA_HOME/node"
test -s "$KALFA_PACKAGE"
`;

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "castro-kalfa-"));
	const stage = join(root, "stage");
	mkdirSync(stage);
	writeFileSync(join(stage, "install.sh"), INSTALLER);
	execFileSync("/usr/bin/tar", ["-czf", join(root, "kalfa.tar.gz"), "-C", stage, "."]);
	server = await startReleasesServer({
		repository: "kinesium/kalfa",
		latestTag: "v0.3.0",
		files: {
			"v0.3.0/kalfa-0.3.0.tar.gz": readFileSync(join(root, "kalfa.tar.gz")),
			"v0.3.0/kalfa-0.3.0.tar.gz.sigstore.json": "{}",
		},
	});
});

afterEach(async () => {
	await server.close();
	rmSync(root, { recursive: true, force: true });
});

const env = () => ({ PATH: process.env.PATH, XDG_DATA_HOME: root, CASTRO_RELEASES_URL: server.url });

it("installs the newest release with its own installer, on Castro's Node, once its provenance holds", async () => {
	const expected: ExpectedProvenance[] = [];
	const check = async () => (_bundle: unknown, provenance: ExpectedProvenance) => void expected.push(provenance);
	expect(await installKalfa(check, { env: env() })).toEqual({ version: "0.3.0", isNew: true });
	expect(expected).toMatchObject([
		{
			repositoryId: 1436280346,
			workflow: ".github/workflows/release.yml",
			ref: "refs/tags/v0.3.0",
			subject: { name: "kalfa-0.3.0.tar.gz" },
		},
	]);
	expect(installedVersion(env())).toBe("0.3.0");
	expect(readFileSync(join(root, "node"), "utf8").trim()).toBe(process.execPath);
	// It is here already, so nothing is downloaded again.
	const downloads = server.requests.length;
	expect(await installKalfa(check, { env: env() })).toEqual({ version: "0.3.0", isNew: false });
	expect(server.requests.length).toBe(downloads + 1);
});

it("takes a release from before kalfa came as a package for none", async () => {
	const old = await startReleasesServer({ repository: "kinesium/kalfa", latestTag: "v0.1.0", files: {} });
	try {
		const options = { env: { ...env(), CASTRO_RELEASES_URL: old.url } };
		await expect(installKalfa(async () => () => {}, options)).rejects.toThrow("no release to install yet");
	} finally {
		await old.close();
	}
});

it("installs nothing whose provenance does not hold", async () => {
	const check = async () => () => {
		throw new Error("The attestation does not verify");
	};
	await expect(installKalfa(check, { env: env() })).rejects.toThrow("The attestation does not verify");
	expect(installedVersion(env())).toBeUndefined();
});
