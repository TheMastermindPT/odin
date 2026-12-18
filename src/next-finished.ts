// next-finished.ts: the features `odin next` leaves out on the integration branch, since
// their work is already there. A feature planned on `main` and built on a branch of its
// own names `main` for ever: once that work is merged and the branch deleted, nothing
// of it is a next step, not even an acceptance that is void by then.
//
// Left out only when all of this holds, and always with a diagnostic naming the commits:
//   - the checked-out branch is `main` or the branch `origin/HEAD` points at (a
//     feature's own branch still owes its review, validation and PR);
//   - no file of the feature waits for an approval or a person to reconcile it;
//   - every slice has an accepted commit (the acceptance may be void) in the history
//     of HEAD, and its build branch is gone (a renamed one lives on: acceptance-history.ts).
// Work that is not in the history, or a slice with no accepted commit (a squash merge
// keeps neither), is not proven finished: the feature stays, and is asked about or broken.
//
// Importable: openFeatures.

import { History } from "./acceptance-history.ts";
import { statusStop } from "./next-parts.ts";
import type { NextReads } from "./next-read.ts";
import { short, Unsure } from "./next-state.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";
import { readGit } from "./status-git.ts";

const ORIGIN = "refs/remotes/origin/";

const isIntegrationBranch = (r: NextReads): boolean => {
	if (r.branch === "main") return true;
	const run = readGit(r.root, ["symbolic-ref", "--quiet", `${ORIGIN}HEAD`]);
	return run.ok && run.stdout.trim() === `${ORIGIN}${r.branch}`;
};

/** True when the feature waits for an approval or a reconcile, in status's words. */
const hasStop = (r: NextReads, feature: FeatureView): boolean => {
	try {
		return statusStop(r, feature, []) !== null;
	} catch (error) {
		if (error instanceof Unsure) return true;
		throw error;
	}
};

/** True when no local branch is `name`, or was renamed from it, the checked-out one
    aside. */
const isGone = (name: string, commit: string, history: History): boolean => {
	const live = history.liveOf([name], commit);
	return live === undefined || live === history.branch;
};

const voidNote = ({ acceptance }: SliceView): string =>
	acceptance?.state === "void" ? `, acceptance void: ${acceptance.reason}` : "";

/** `<id> at <commit>` when the slice's accepted work is in HEAD and its build branch is
    gone, else null. */
const mergedSlice = (
	slice: SliceView,
	head: string,
	history: History,
): string | null => {
	const { build_branch: built } = slice;
	const commit = slice.acceptance?.commit ?? null;
	if (built === undefined || commit === null) return null;
	return isGone(built, commit, history) && history.holds(head, commit)
		? `${slice.id} at ${short(commit)}${voidNote(slice)}`
		: null;
};

/** What says that every slice of `feature` is merged, or null when one is not. */
const mergedWork = (
	r: NextReads,
	feature: FeatureView,
	history: History,
): string | null => {
	const { head } = r;
	if (head === null || feature.slices.length === 0) return null;
	const merged = feature.slices.map((s) => mergedSlice(s, head, history));
	return merged.includes(null) ? null : merged.join("; ");
};

/** `named` (the features that name the branch) without the finished ones, and one
    diagnostic for each feature left out. */
export const openFeatures = (
	r: NextReads,
	named: readonly FeatureView[],
): { readonly open: readonly FeatureView[]; readonly leftOut: string[] } => {
	if (named.length === 0 || !isIntegrationBranch(r))
		return { open: named, leftOut: [] };
	const history = new History(r.read.repo);
	const leftOut: string[] = [];
	const open = named.filter((feature) => {
		const work = mergedWork(r, feature, history);
		if (work === null || hasStop(r, feature)) return true;
		leftOut.push(
			`feature ${feature.slug} left out: its work is already in ${r.branch} and its build branches are gone (${work}); pass --feature ${feature.slug} to read it anyway`,
		);
		return false;
	});
	return { open, leftOut };
};
