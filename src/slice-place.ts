// slice-place.ts: the check `odin reprove-red --slice-file` makes before it runs, so a
// proof line is never written under a slice the commit is not. A slice file of a
// feature: the commit is its accepted commit, or its candidate by the one rule `odin
// next` names preflight's `--candidate` with (slice-candidate.ts sliceCandidate), the
// same commit preflight's reprove lines carry as `--commit`. A flat design: the head of
// its `branch:`. A commit that names nothing, a proof record that cannot be read and a
// candidate that cannot be told are each a reason, never a pass.
//
// Importable: placeProblem.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { runGit } from "./git.ts";
import { sliceIdOf } from "./proof-log.ts";
import { readProof } from "./proof-show.ts";
import { sliceCandidate } from "./slice-candidate.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";
import { readStatus } from "./status-read.ts";

/** A named slice file (`--slice-file`, absolute) and the commit a run judges. */
type Named = {
	readonly cwd: string;
	readonly file: string;
	readonly commit: string;
};

/** The commit `ref` names in `cwd`, or null. */
const commitIn = (cwd: string, ref: string): string | null => {
	const run = runGit(cwd, [
		"rev-parse",
		"--verify",
		"--quiet",
		`${ref}^{commit}`,
	]);
	return run.ok ? run.stdout.trim() : null;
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

/** The candidate of slice `index` of `feature`, or why it cannot be told. */
const candidateOf = (
	named: Named,
	read: ReturnType<typeof readStatus>,
	{ feature, index }: { feature: FeatureView; index: number },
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
	const contractOf = (s: SliceView) => sliceIdOf(join(read.home, s.file));
	const reads = {
		feature: feature.slug,
		slices: feature.slices,
		contractOf,
		preflightsOf: proof.preflightsOf,
		reaches: (commit: string, tip: string) =>
			isAncestor(read.repo.root, commit, tip),
	};
	return sliceCandidate(reads, {
		index,
		head,
		contract: contractOf(slice) ?? "",
	});
};

/** Why the commit is not the flat design's (its `branch:` head), or null. */
const designProblem = (named: Named, sha: string): string | null => {
	let branch: string | undefined;
	try {
		branch = splitFrontmatter(readFileSync(named.file, "utf-8")).fm.branch;
	} catch {
		branch = undefined;
	}
	if (
		branch !== undefined &&
		commitIn(named.cwd, `refs/heads/${branch}`) === sha
	)
		return null;
	return `--commit ${named.commit} is not ${named.file}'s: not the head of its branch ${branch ?? "(none)"}`;
};

/** Why the commit is not the named slice file's (see the header), or null when it is. */
export const placeProblem = (named: Named): string | null => {
	const sha = commitIn(named.cwd, named.commit);
	if (sha === null) return `--commit ${named.commit} names no commit`;
	const read = readStatus(named.cwd);
	const at = placeIn(read, named);
	if (at === undefined) return designProblem(named, sha);
	const slice = at.feature.slices[at.index] as SliceView;
	if (slice.acceptance?.commit === sha) return null;
	const candidate = candidateOf(named, read, at);
	if ("sha" in candidate && candidate.sha === sha) return null;
	const said =
		"sha" in candidate ? `its candidate is ${candidate.sha}` : candidate.why;
	return `--commit ${named.commit} is not slice ${slice.id}'s: neither its accepted commit nor its candidate (${said})`;
};
