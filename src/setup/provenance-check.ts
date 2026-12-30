// The check of a release's build provenance against Sigstore's trust root as it is now, which is fetched and kept.
// Static rather than imported where used: esbuild gives a CommonJS package imported dynamically no named exports, so
// what checks releases loads this module only then.
import { getTrustedRoot } from "@sigstore/tuf";
import { verifyProvenance } from "./attestation.ts";
import { installLayout } from "./install-layout.ts";
import type { ProvenanceCheck } from "./releases.ts";
import { reason } from "./runtimes.ts";

export async function provenanceCheck(): Promise<ProvenanceCheck> {
	const trustedRoot = await getTrustedRoot({ cachePath: installLayout().sigstoreDir }).catch((error: unknown) => {
		throw new Error(`Could not fetch Sigstore's trust root, which releases are checked against: ${reason(error)}`);
	});
	return (bundle, expected) => verifyProvenance(bundle, expected, trustedRoot);
}
