// slice-place.ts: the check `odin reprove-red --slice-file` makes before it runs, so a
// proof line is never written under a slice the commit is not. A slice file of a
// feature: the commit is its accepted commit, one a preflight of the named contract ran
// at, or its candidate by the one rule `odin next` names preflight's `--candidate` with
// (slice-candidate.ts sliceCandidate), the same commit preflight's reprove lines carry as
// `--commit`. A flat design: the head of its `branch:`, the work under a merge of the
// target on top of it, a commit with only Odin's own records between it and one of those
// (record-commits.ts), or a commit a preflight of the named contract ran at. For both also
// a merge of the target solved by hand after such a commit, or one above it. A commit
// that names nothing, a proof record that cannot be read and a
// candidate that cannot be told are each a reason, never a pass.
//
// Importable: placeProblem.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { contractNames } from "./contract-name.ts";
import { readProof } from "./proof-read.ts";
import { workUnder } from "./record-commits.ts";
import { type Candidate, sliceCandidate } from "./slice-candidate.ts";
import { candidateReads, commitIn } from "./slice-passed.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";
import { readStatus } from "./status-read.ts";
import { handTargetMerges, targetMerges } from "./target-merge.ts";

/** A named slice file (`--slice-file`, absolute) and the commit a run judges. */
type Named = {
	readonly cwd: string;
	readonly file: string;
	/** The Test Contract of the file the run is for, or null. */
	readonly contract: string | null;
	readonly commit: string;
};

/** The feature and index of the named file's slice view, by real path. */
const placeIn = (read: ReturnType<typeof readStatus>, named: Named) => {
	const wanted = realPosix(named.file);
	const features: readonly FeatureView[] = Array.isArray(read.parts.features)
		? read.parts.features
		: [];
	for (const feature of features) {
		const index = feature.slices.findIndex(
			(s) => realPosix(join(read.home, s.file)) === wanted,
		);
		if (index !== -1) return { feature, index };
	}
	return undefined;
};

type At = { readonly feature: FeatureView; readonly index: number };

/** True when a preflight of the named contract judged the commit `sha`: that record says
    already whose commit it is, however far the branch went on (a fix commit, the commit
    a later slice stands on). */
const wasJudged = (
	{ cwd, contract, file }: Named,
	read: ReturnType<typeof readStatus>,
	{ feature, sha }: { readonly feature: string | null; readonly sha: string },
): boolean => {
	const proof = readProof(cwd);
	if (contract === null || "broken" in proof) return false;
	const name = contractNames(read)({ feature, contract, abs: file });
	return proof
		.preflightsOf(name)
		.some((p) => p.commit === sha || isOnHandMerge(cwd, p.commit, sha));
};

/** True when the slice is accepted at `sha`, or before a merge under it that it owes a run
    after. */
const wasAccepted = (
	{ cwd }: Named,
	{ acceptance }: SliceView,
	sha: string,
): boolean => {
	const commit = acceptance?.commit ?? null;
	if (commit === null) return false;
	return commit === sha || isOnHandMerge(cwd, commit, sha);
};

/** True when a merge of the target solved by hand came after the slice's work at `from`,
    on the way to `sha`: the slice owes a run there (hand-merge.ts). */
const isOnHandMerge = (cwd: string, from: string, sha: string): boolean =>
	isAncestor(cwd, from, sha) &&
	handTargetMerges(cwd, { base: from, tip: sha }).length > 0;

/** The candidate of slice `index` of `feature`, or why it cannot be told. */
const candidateOf = (
	named: Named,
	read: ReturnType<typeof readStatus>,
	{ feature, index }: At,
) => {
	const slice = feature.slices[index] as SliceView;
	const head = commitIn(named.cwd, `refs/heads/${slice.build_branch ?? ""}`);
	if (head === null)
		return {
			why: `its build branch ${slice.build_branch ?? "(none)"} names no commit`,
		};
	const proof = readProof(named.cwd);
	if ("broken" in proof)
		return { why: `the proof record cannot be read: ${proof.broken[0]}` };
	const at = { root: read.repo.root, home: read.home, feature };
	return sliceCandidate(candidateReads(at, proof), { index, head });
};

/** Why `sha` is not the candidate, or null when it is. */
const candidateProblem = (candidate: Candidate, sha: string): string | null => {
	if (!("sha" in candidate)) return candidate.why;
	return candidate.sha === sha ? null : `its candidate is ${candidate.sha}`;
};

/** The `branch:` of the named flat design, or undefined. */
const designBranch = ({ file }: Named): string | undefined => {
	try {
		return splitFrontmatter(readFileSync(file, "utf-8")).fm.branch;
	} catch {
		return undefined;
	}
};

/** True when `sha` is the head of `branch`, or the work under the merges of the target on
    top of it, as `odin next` takes it; or only commits of Odin's own records came between
    `sha` and one of the two. */
const isWorkOf = ({ cwd }: Named, branch: string, sha: string): boolean => {
	const head = commitIn(cwd, `refs/heads/${branch}`);
	if (head === null) return false;
	return [head, targetMerges(cwd, head)?.work ?? head].some(
		(tip) =>
			isAncestor(cwd, sha, tip) && workUnder(cwd, sha) === workUnder(cwd, tip),
	);
};

/** Why the commit is not the flat design's, or null: it is when it is its branch's work,
    or a commit a preflight of the named contract judged. */
const designProblem = (
	named: Named,
	read: ReturnType<typeof readStatus>,
	sha: string,
): string | null => {
	const branch = designBranch(named) ?? "(none)";
	if (isWorkOf(named, branch, sha)) return null;
	if (wasJudged(named, read, { feature: null, sha })) return null;
	return `--commit ${named.commit} is not ${named.file}'s: not the head of its branch ${branch}`;
};

/** Why the commit is not the named slice file's (see the header), or null when it is. */
export const placeProblem = (named: Named): string | null => {
	const sha = commitIn(named.cwd, named.commit);
	if (sha === null) return `--commit ${named.commit} names no commit`;
	const read = readStatus(named.cwd);
	const at = placeIn(read, named);
	if (at === undefined) return designProblem(named, read, sha);
	const slice = at.feature.slices[at.index] as SliceView;
	const feature = at.feature.slug;
	const isOwn =
		wasAccepted(named, slice, sha) || wasJudged(named, read, { feature, sha });
	if (isOwn) return null;
	const said = candidateProblem(candidateOf(named, read, at), sha);
	if (said === null) return null;
	return `--commit ${named.commit} is not slice ${slice.id}'s: neither its accepted commit nor its candidate (${said})`;
};
