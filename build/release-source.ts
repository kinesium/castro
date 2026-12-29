// Where Castro's releases come from (ADR-0021): the GitHub repository package.json names, GitHub's id of it, and the
// workflow there that builds and attests them; castro update requires a release's attestation to name the last two.
import type { ReleaseSource } from "../src/setup/castro-package.ts";

export const RELEASE_WORKFLOW = ".github/workflows/release.yml";
/** `gh api repos/kinesium/castro -q .id`; the same whatever the repository is called and whoever owns it. */
const REPOSITORY_ID = 1480700538;

export function releaseSource(manifest: Record<string, unknown>): ReleaseSource {
	const url = (manifest.repository as { url?: unknown } | undefined)?.url;
	const repository = typeof url === "string" ? /github\.com[/:]([^/]+\/[^/.]+?)(\.git)?$/.exec(url)?.[1] : undefined;
	if (!repository) throw new Error("package.json's repository names no GitHub repository for Castro's releases");
	return { repository, repositoryId: REPOSITORY_ID, workflow: RELEASE_WORKFLOW };
}
