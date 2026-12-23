// target-merge.ts: the merges of the integration target into a feature branch, which bring
// in other features' work and are no slice's. A commit of a branch is one when it has two
// parents and an integration ref (`origin/HEAD`, `main`) holds the second one but not the
// commit itself. Only the first-parent line is read. A merge of any other branch, or of a
// target that is neither ref, is the feature's own work.
//
//   targetMerges  for a tip: `work`, the feature's newest own commit under the target
//                 merges on top of it.
//   coveredWork   the tip's work, with each commit under it that only merges without a
//                 conflict came after (git merge-tree makes the same tree): a review of
//                 one of those still covers the tip. A git that cannot tell (older than
//                 2.38) counts the merge as solved by hand.
//   afterMerges   the base of a later slice: the last target merge right after `base`, so
//                 that the slice is not judged by what the merge brought in.
//
//   targetMergesIn  every merge of the target in a range, for the validations it outdates.
//
//   isTargetWork  a commit that only a merge of the target brought in.
//
// Importable: INTEGRATION_REFS, targetMerges, coveredWork, targetMergesIn, afterMerges,
// isTargetWork, TargetMerges.

import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { gitProblem } from "./git.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import { workUnder } from "./record-commits.ts";
import { readGit } from "./status-git.ts";

export const INTEGRATION_REFS = ["origin/HEAD", "main"] as const;

export type TargetMerges = { readonly work: string };

type Merge = { readonly own: string; readonly theirs: string };

/** A commit of the repository at `root`. */
type At = { readonly root: string; readonly commit: string };

/** The parents of a commit, its own line's first. */
const parentsOf = ({ root, commit }: At): readonly string[] => {
	const run = readGit(root, ["rev-list", "--parents", "-n", "1", commit]);
	if (!run.ok) throw new Error(`cannot read ${commit}: ${gitProblem(run)}`);
	return run.stdout.trim().split(" ").slice(1);
};

/** True when `ref` exists, holds `theirs` and does not hold the commit itself. */
const isTargetRef = (at: At, theirs: Rev) => (ref: Rev) =>
	readGit(at.root, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]).ok &&
	isAncestor(at.root, theirs, ref) &&
	!isAncestor(at.root, at.commit, ref);

/** True when the target holds the commit but not `tip`: work a merge of the target
    brought into the line of `tip`. */
export const isTargetWork = (at: At, tip: Rev): boolean =>
	INTEGRATION_REFS.some(isTargetRef({ ...at, commit: tip }, at.commit));

/** The parents of a commit when it merges the target, else null. */
const mergeAt = (at: At): Merge | null => {
	const parents = parentsOf(at);
	if (parents.length !== 2) return null;
	const [own = "", theirs = ""] = parents;
	return INTEGRATION_REFS.some(isTargetRef(at, theirs))
		? { own, theirs }
		: null;
};

/** True when git alone makes the tree of the merge out of its parents. */
const isClean = ({ root, commit }: At, { own, theirs }: Merge): boolean => {
	const made = readGit(root, ["merge-tree", "--write-tree", own, theirs]);
	const tree = readGit(root, ["rev-parse", `${commit}^{tree}`]);
	return made.ok && tree.ok && made.stdout.trim() === tree.stdout.trim();
};

/** What the target merges on top of `tip` stand on, or null when there is none. */
export const targetMerges = (root: AbsPath, tip: Rev): TargetMerges | null => {
	let work = tip;
	for (
		let merge = mergeAt({ root, commit: work });
		merge !== null;
		merge = mergeAt({ root, commit: work })
	)
		work = merge.own;
	return work === tip ? null : { work };
};

/** The work a review of which still covers `tip`, newest first: that of the tip, then
    that under each merge of the target made without a conflict. Commits of Odin's own
    records on top of any of them are left out (record-commits.ts). */
export const coveredWork = (root: AbsPath, tip: Rev): readonly Rev[] => {
	let commit = workUnder(root, tip);
	const covered = [commit];
	for (
		let merge = mergeAt({ root, commit });
		merge !== null && isClean({ root, commit }, merge);
		merge = mergeAt({ root, commit })
	) {
		commit = workUnder(root, merge.own);
		covered.push(commit);
	}
	return covered;
};

type Range = { readonly base: string; readonly tip: string };

/** The first-parent commits of `base..tip`, oldest first, or those `only` picks. */
const lineOf = (
	root: AbsPath,
	{ base, tip }: Range,
	only: readonly string[] = [],
): string[] => {
	const range = `${base}..${tip}`;
	const line = ["rev-list", "--first-parent", "--reverse", ...only, range];
	const run = readGit(root, line);
	if (!run.ok) throw new Error(`cannot read ${range}: ${gitProblem(run)}`);
	return run.stdout.split("\n").filter(Boolean);
};

/** The merges of the target on the feature's own line in `base..tip`, oldest first. */
export const targetMergesIn = (root: AbsPath, range: Range): string[] =>
	lineOf(root, range, ["--merges"]).filter(
		(commit) => mergeAt({ root, commit }) !== null,
	);

/** `base`, or the last of the target merges that come right after it on the way to
    `candidate`. */
export const afterMerges = (
	root: AbsPath,
	{ base, candidate }: { readonly base: Rev; readonly candidate: Rev },
): Rev => {
	let last = base;
	for (const commit of lineOf(root, { base, tip: candidate })) {
		if (mergeAt({ root, commit })?.own !== last) break;
		last = commit;
	}
	return last;
};
