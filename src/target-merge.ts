// target-merge.ts: the merges of the integration target into a feature branch, which bring
// in other features' work and are no slice's. A commit of a branch is one when it has two
// parents and an integration ref (integration-refs.ts) holds the second one but not the
// commit itself. Only the first-parent line is read. A merge of any other branch, or of a
// target that is neither ref, is the feature's own work.
//
//   targetMerges  for a tip: `work`, the feature's newest own commit under the target
//                 merges on top of it.
//   coveredWork   the tip's work, with each commit under it that only merges without a
//                 conflict came after (git merge-tree makes the same tree): a review of
//                 one of those still covers the tip. A git that cannot tell (older than
//                 2.38) counts the merge as solved by hand.
//   targetMergesIn  every merge of the target in a range, for the validations it outdates
//                 and the base of a later slice (slice-start.ts).
//
//   isTargetWork  a commit that the target holds and that is not its tip's alone.
//   broughtIn     the same, but for the feature's own commits, which the target may hold since.
//   newestHandMerge  the newest of them with edits made by hand, and the files edited, for
//                 the full suite that is then owed (hand-merge.ts).
//   lineOf        the first-parent commits of a range.
//   handMergesIn  the merges of any other branch in a range with edits made by hand.
//
// Commits of Odin's own records (record-commits.ts) on top of a merge, between two of them
// or before one change nothing of this.
//
// Importable: targetMerges, coveredWork, targetMergesIn, isTargetWork, broughtIn, handMergesIn,
// newestHandMerge, lineOf, HandMerge, TargetMerges.

import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { gitProblem, nulFields } from "./git.ts";
import { integrationRefs } from "./integration-refs.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import { workUnder } from "./record-commits.ts";
import { readGit } from "./status-git.ts";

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

/** True when an integration ref holds `theirs` and does not hold the commit itself. */
const isTarget = ({ root, commit }: At, theirs: Rev): boolean =>
	integrationRefs(root).some(
		(ref) => isAncestor(root, theirs, ref) && !isAncestor(root, commit, ref),
	);

/** True when the target holds the commit but not `tip`: work a merge of the target
    brought into the line of `tip`. */
export const isTargetWork = (at: At, tip: Rev): boolean =>
	isTarget({ ...at, commit: tip }, at.commit);

/** The parents of a commit when it merges the target, else null. */
const mergeAt = (at: At): Merge | null => {
	const parents = parentsOf(at);
	if (parents.length !== 2) return null;
	const [own = "", theirs = ""] = parents;
	return isTarget(at, theirs) ? { own, theirs } : null;
};

/** The files of the merge that git alone does not make out of its parents: each conflict
    (its tree may hold one side of it, with no marker), and each edit beside one. A git that
    cannot tell (older than 2.38) names every file the merge changed. */
const editedIn = ({ root, commit }: At, { own, theirs }: Merge): string[] => {
	const names = ["--name-only", "-z"];
	const args = ["merge-tree", "--write-tree", ...names, own, theirs];
	const made = readGit(root, args);
	// The tree, the conflicted files, an empty field, then messages; status 1 with conflicts.
	const [tree = "", ...rest] = made.stdout.split("\0");
	const isTold = made.ok || (made.status === 1 && /^[0-9a-f]{40,}$/.test(tree));
	const conflicts = isTold ? rest.slice(0, Math.max(0, rest.indexOf(""))) : [];
	const from = isTold ? tree : own;
	const diff = ["diff-tree", "-r", "--no-renames", ...names, from, commit];
	const run = readGit(root, diff);
	if (!run.ok) throw new Error(`cannot read ${commit}: ${gitProblem(run)}`);
	return [...new Set([...conflicts, ...nulFields(run.stdout)])];
};

/** True when git alone makes the tree of the merge out of its parents. */
const isClean = (at: At, merge: Merge): boolean =>
	editedIn(at, merge).length === 0;

/** The merges of the target on top of `tip`, the newest first, each with the commit it is.
    Commits of Odin's own records on top of one, and between two, are passed over: the one
    way down a branch, for every function here. */
function* mergesOn(root: AbsPath, tip: Rev): Generator<Merge & At> {
	let commit = workUnder(root, tip);
	for (
		let merge = mergeAt({ root, commit });
		merge !== null;
		merge = mergeAt({ root, commit })
	) {
		yield { root, commit, ...merge };
		commit = workUnder(root, merge.own);
	}
}

/** What the target merges on top of `tip` stand on, or null when there is none. */
export const targetMerges = (root: AbsPath, tip: Rev): TargetMerges | null => {
	const last = [...mergesOn(root, tip)].at(-1);
	return last === undefined ? null : { work: last.own };
};

/** The work a review of which still covers `tip`, newest first: that of the tip, then
    that under each merge of the target made without a conflict. Commits of Odin's own
    records on top of any of them are left out (record-commits.ts). */
export const coveredWork = (root: AbsPath, tip: Rev): readonly Rev[] => {
	const covered = [workUnder(root, tip)];
	for (const merge of mergesOn(root, tip)) {
		if (!isClean(merge, merge)) break;
		covered.push(workUnder(root, merge.own));
	}
	return covered;
};

/** A merge of the target with edits made by hand: the commit and the files edited. */
export type HandMerge = {
	readonly sha: Rev;
	readonly files: readonly string[];
};

/** The newest merge of the target on the feature's own line up to `tip` that holds edits
    made by hand, of those `isAsked` picks, or null. */
export const newestHandMerge = (
	root: AbsPath,
	tip: Rev,
	isAsked: (sha: Rev) => boolean,
): HandMerge | null => {
	const target = integrationRefs(root);
	const line = lineOf(root, tip, ["--merges", "--not", ...target]).reverse();
	for (const sha of line.filter(isAsked)) {
		const at = { root, commit: sha };
		const merge = mergeAt(at);
		const files = merge === null ? [] : editedIn(at, merge);
		if (files.length > 0) return { sha, files };
	}
	return null;
};

/** The merges of other branches in `base..tip` whose tree git alone does not make out of
    their parents, but those the target holds: edits made by hand, that no commit of the
    range shows. */
export const handMergesIn = (
	root: AbsPath,
	{ base, tip }: Range,
): readonly Rev[] => {
	const range = `${base}..${tip}`;
	const run = readGit(root, ["rev-list", "--merges", range]);
	if (!run.ok) throw new Error(`cannot read ${range}: ${gitProblem(run)}`);
	return run.stdout
		.split("\n")
		.filter(Boolean)
		.filter((commit) => !isTargetWork({ root, commit }, tip))
		.filter((commit) => mergeAt({ root, commit }) === null)
		.filter((commit) => {
			const [own = "", theirs = "", ...more] = parentsOf({ root, commit });
			return more.length > 0 || !isClean({ root, commit }, { own, theirs });
		});
};

type Range = { readonly base: string; readonly tip: string };

/** The first-parent commits of `range` (`base..tip`), oldest first, or those `only` picks. */
export const lineOf = (
	root: AbsPath,
	range: string,
	only: readonly string[] = [],
): string[] => {
	const line = ["rev-list", "--first-parent", "--reverse", range, ...only];
	const run = readGit(root, line);
	if (!run.ok) throw new Error(`cannot read ${range}: ${gitProblem(run)}`);
	return run.stdout.split("\n").filter(Boolean);
};

/** The merges of the target on the feature's own line in `base..tip`, oldest first. */
export const targetMergesIn = (root: AbsPath, { base, tip }: Range): string[] =>
	lineOf(root, `${base}..${tip}`, ["--merges"]).filter(
		(commit) => mergeAt({ root, commit }) !== null,
	);

/** Tells whether a commit of `base..tip` came from the target: the target holds it, and a
    merge of the target brought it in, or it was not made on top of `base`, a commit of the
    feature. Which parent of a merge is the first says nothing: the target may hold the
    feature's own commits by now, and the branch may have moved on to that merge. When the
    target holds `tip` too, only what it had before it took `base` came from it. */
export const broughtIn = (
	root: AbsPath,
	{ base, tip }: Range,
): ((commit: Rev) => boolean) => {
	const merges = targetMergesIn(root, { base, tip });
	const before = integrationRefs(root)
		.filter((ref) => isAncestor(root, tip, ref))
		.flatMap((ref) => {
			const line = lineOf(root, `${base}..${ref}`);
			const last = line.findLast((sha) => !isAncestor(root, base, sha));
			return last === undefined ? [] : [last];
		});
	const isMergedIn = (commit: Rev): boolean =>
		merges.some(
			(merge) =>
				isAncestor(root, commit, merge) &&
				!isAncestor(root, commit, `${merge}^1`),
		);
	return (commit) =>
		isTargetWork({ root, commit }, tip)
			? !isAncestor(root, base, commit) || isMergedIn(commit)
			: before.some((last) => isAncestor(root, commit, last));
};
