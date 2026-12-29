// Checks a release's build provenance (ADR-0021): the Sigstore bundle published beside the release's package, which
// GitHub's attest action made when CI built it. Sigstore's verifier checks its signature, its certificate and the
// transparency log's record of it against Sigstore's trust root; Castro then requires the signer to be the release
// workflow of the repository at the release's tag, and the package to be the file it attests. It knows the repository
// by GitHub's id of it, which the certificate names and which stays as the repository is renamed or moves to another
// owner, where its name does not.
import { bundleFromJSON } from "@sigstore/bundle";
import type { TrustedRoot } from "@sigstore/protobuf-specs";
import { toSignedEntity, toTrustMaterial, Verifier } from "@sigstore/verify";

/** What a release's provenance must say. */
export interface ExpectedProvenance {
	/** GitHub's id of the repository. */
	repositoryId: number;
	/** The workflow that built it, as a path in the repository. */
	workflow: string;
	/** The git ref the workflow ran for, such as refs/tags/v0.2.0. */
	ref: string;
	/** The file it attests, by its name and SHA-256. */
	subject: { name: string; sha256: string };
}

const GITHUB_ACTIONS_ISSUER = "https://token.actions.githubusercontent.com";
const SLSA_PROVENANCE_V1 = "https://slsa.dev/provenance/v1";
const IN_TOTO_STATEMENT_V1 = "https://in-toto.io/Statement/v1";
/** Where Sigstore's certificates keep GitHub's id of the repository whose workflow ran: "Source Repository Identifier". */
const SOURCE_REPOSITORY_ID = [1, 3, 6, 1, 4, 1, 57264, 1, 15];

interface InTotoStatement {
	_type?: string;
	predicateType?: string;
	subject?: { name?: string; digest?: Record<string, string> }[];
	predicate?: {
		buildDefinition?: { externalParameters?: { workflow?: { repository?: string; path?: string; ref?: string } } };
	};
}

/** Throws, saying why, unless the bundle proves that the workflow built the subject from the ref. */
export function verifyProvenance(bundleJson: unknown, expected: ExpectedProvenance, trustedRoot: TrustedRoot): void {
	const bundle = bundleFromJSON(bundleJson);
	if (bundle.content.$case !== "dsseEnvelope") throw new Error("The attestation holds no signed statement");
	const verifier = new Verifier(toTrustMaterial(trustedRoot), {
		tlogThreshold: 1,
		ctlogThreshold: 1,
		timestampThreshold: 1,
	});
	const signer = `${expected.workflow}@${expected.ref} of the GitHub repository ${expected.repositoryId}`;
	let signedBy: string | undefined;
	try {
		const { identity } = verifier.verify(toSignedEntity(bundle), {
			subjectAlternativeName: new RegExp(
				`^https://github\\.com/[^/]+/[^/]+/${RegExp.escape(expected.workflow)}@${RegExp.escape(expected.ref)}$`,
			),
			extensions: { issuer: GITHUB_ACTIONS_ISSUER },
			oids: [{ oid: { id: SOURCE_REPOSITORY_ID }, value: Buffer.from(String(expected.repositoryId)) }],
		});
		signedBy = identity?.subjectAlternativeName;
	} catch (error) {
		throw new Error(`The attestation does not verify as signed by ${signer}: ${(error as Error).message}`);
	}

	const { payload, payloadType } = bundle.content.dsseEnvelope;
	if (payloadType !== "application/vnd.in-toto+json") throw new Error(`The attestation signs a ${payloadType}`);
	const statement = JSON.parse(payload.toString("utf8")) as InTotoStatement;
	if (statement._type !== IN_TOTO_STATEMENT_V1 || statement.predicateType !== SLSA_PROVENANCE_V1) {
		throw new Error(`The attestation is not SLSA build provenance, but ${statement.predicateType}`);
	}
	const workflow = statement.predicate?.buildDefinition?.externalParameters?.workflow;
	if (`${workflow?.repository}/${workflow?.path}@${workflow?.ref}` !== signedBy) {
		throw new Error(`The attestation names the build ${JSON.stringify(workflow)}, not its signer ${signedBy}`);
	}
	const subject = statement.subject?.find((candidate) => candidate.name === expected.subject.name);
	if (!subject) throw new Error(`The attestation does not attest ${expected.subject.name}`);
	if (subject.digest?.sha256 !== expected.subject.sha256) {
		throw new Error(
			`${expected.subject.name} has the SHA-256 ${expected.subject.sha256}, but the attestation attests ${subject.digest?.sha256}`,
		);
	}
}
