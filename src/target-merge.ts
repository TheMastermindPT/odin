// target-merge.ts: the merges of the integration target into a feature branch, which bring
// in other features' work and are no slice's. A commit of a branch is one when it has two
// parents and an integration ref (`origin/HEAD`, `main`) holds the second one but not the
// commit itself. Only the first-parent line is read. A merge of any other branch, or of a
// target that is neither ref, is the feature's own work.
//
//   targetMerges  for a tip: `work`, the feature's newest own commit under the target
//                 merges on top of it, and `clean`, the tip with each commit under it that
//                 only merges without a conflict came after (git merge-tree makes the same
//                 tree). A review of one of those still covers the tip. A git that cannot
//                 tell (older than 2.38) counts the merge as solved by hand.
//   afterMerges   the base of a later slice: the last target merge right after `base`, so
//                 that the slice is not judged by what the merge brought in.
//
//   targetMergesIn  every merge of the target in a range, for the validations it outdates.
//
// Importable: INTEGRATION_REFS, targetMerges, targetMergesIn, afterMerges, TargetMerges.

import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { gitProblem } from "./git.ts";
import { readGit } from "./status-git.ts";

export const INTEGRATION_REFS = ["origin/HEAD", "main"] as const;

export type TargetMerges = {
	readonly work: string;
	/** The tip first. */
	readonly clean: readonly string[];
};

type Merge = { readonly own: string; readonly theirs: string };

/** The parents of `commit`, its own line's first. */
const parentsOf = (root: string, commit: string): readonly string[] => {
	const run = readGit(root, ["rev-list", "--parents", "-n", "1", commit]);
	if (!run.ok) throw new Error(`cannot read ${commit}: ${gitProblem(run)}`);
	return run.stdout.trim().split(" ").slice(1);
};

/** The parents of `commit` when it merges the target, else null. */
const mergeAt = (root: string, commit: string): Merge | null => {
	const parents = parentsOf(root, commit);
	if (parents.length !== 2) return null;
	const [own = "", theirs = ""] = parents;
	const isTarget = INTEGRATION_REFS.some(
		(ref) =>
			readGit(root, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]).ok &&
			isAncestor(root, theirs, ref) &&
			!isAncestor(root, commit, ref),
	);
	return isTarget ? { own, theirs } : null;
};

/** True when git alone makes the tree of `merge` out of its parents. */
const isClean = (
	root: string,
	merge: string,
	{ own, theirs }: Merge,
): boolean => {
	const made = readGit(root, ["merge-tree", "--write-tree", own, theirs]);
	const tree = readGit(root, ["rev-parse", `${merge}^{tree}`]);
	return made.ok && tree.ok && made.stdout.trim() === tree.stdout.trim();
};

/** What the target merges on top of `tip` stand on, or null when there is none. */
export const targetMerges = (
	root: string,
	tip: string,
): TargetMerges | null => {
	const clean = [tip];
	let work = tip;
	for (
		let merge = mergeAt(root, work);
		merge !== null;
		merge = mergeAt(root, work)
	) {
		if (clean.at(-1) === work && isClean(root, work, merge))
			clean.push(merge.own);
		work = merge.own;
	}
	return work === tip ? null : { work, clean };
};

/** The first-parent commits of `base..tip`, oldest first. */
const lineOf = (root: string, base: string, tip: string): string[] => {
	const range = `${base}..${tip}`;
	const run = readGit(root, ["rev-list", "--first-parent", "--reverse", range]);
	if (!run.ok) throw new Error(`cannot read ${range}: ${gitProblem(run)}`);
	return run.stdout.split("\n").filter(Boolean);
};

/** The merges of the target on the feature's own line in `base..tip`, oldest first. */
export const targetMergesIn = (
	root: string,
	{ base, tip }: { readonly base: string; readonly tip: string },
): string[] =>
	lineOf(root, base, tip).filter((commit) => mergeAt(root, commit) !== null);

/** `base`, or the last of the target merges that come right after it on the way to
    `candidate`. */
export const afterMerges = (
	root: string,
	{ base, candidate }: { readonly base: string; readonly candidate: string },
): string => {
	let last = base;
	for (const commit of lineOf(root, base, candidate)) {
		if (mergeAt(root, commit)?.own !== last) break;
		last = commit;
	}
	return last;
};
