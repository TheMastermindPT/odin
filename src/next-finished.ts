// next-finished.ts: the features `odin next` leaves out on the integration branch, since
// their work is already there. A feature planned on `main` and built on a branch of its
// own names `main` for ever: once that work is merged and the branch deleted, nothing
// of it is a next step, not even an acceptance that is void by then.
//
// Left out only when all of this holds, and always with a diagnostic naming the commits:
//   - the checked-out branch is `main`, the branch `origin/HEAD` points at, or without
//     those the default branch integration-refs.ts tells (a
//     feature's own branch still owes its review, validation and PR);
//   - no file of the feature waits for an approval or a person to reconcile it;
//   - its intent plans no slice that has no file (`later_slices`), and the field can be
//     read;
//   - every slice has an accepted commit (the acceptance may be void) in the history
//     of HEAD, and its build branch is gone: no local branch has the name (the checked-out
//     one included) or was renamed from it (acceptance-history.ts), and no remote-tracking
//     branch of that name holds a commit that HEAD does not.
// That proves where the accepted commits are, not that the feature is done: its intent may
// list Deferred Work, which the diagnostic says. Work that is not in the history, or a slice with no accepted commit (a squash merge
// keeps neither), is not proven finished: the feature stays, and is asked about or broken.
//
// Importable: openFeatures.

import { History, once } from "./acceptance-history.ts";
import { gitProblem } from "./git.ts";
import { integrationRefs } from "./integration-refs.ts";
import { sectionsOf } from "./markdown.ts";
import { laterSlice, statusStop } from "./next-parts.ts";
import type { NextReads } from "./next-read.ts";
import { short, Unsure, unsure } from "./next-state.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";
import { readGit } from "./status-git.ts";

const ORIGIN = "refs/remotes/origin/";

const isIntegrationBranch = (r: NextReads): boolean => {
	if (r.branch === "main") return true;
	if (integrationRefs(r.root).includes(r.branch)) return true;
	const run = readGit(r.root, ["symbolic-ref", "--quiet", `${ORIGIN}HEAD`]);
	return run.ok && run.stdout.trim() === `${ORIGIN}${r.branch}`;
};

/** True when the feature waits for an approval or a reconcile, in status's words, or its
    intent plans a slice that has no file yet; also when one of them cannot be told. */
const isOwed = (r: NextReads, feature: FeatureView): boolean => {
	try {
		return (
			statusStop(r, feature, []) !== null || laterSlice(r, feature) !== null
		);
	} catch (error) {
		if (error instanceof Unsure) return true;
		throw error;
	}
};

type RemoteTip = { readonly ref: string; readonly commit: string };

/** What merged work is judged against: HEAD, the branches here and the remotes' ones. */
type Merged = {
	readonly head: string;
	readonly history: History;
	readonly remotes: () => readonly RemoteTip[];
};

const readRemotes = (root: string): readonly RemoteTip[] => {
	const format = "--format=%(objectname) %(refname)";
	const run = readGit(root, ["for-each-ref", format, "refs/remotes"]);
	if (!run.ok)
		throw unsure(
			`cannot list the remote-tracking branches: ${gitProblem(run)}`,
			"a person settles the repository, then runs odin next again",
		);
	return run.stdout
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => {
			const at = line.indexOf(" ");
			return { commit: line.slice(0, at), ref: line.slice(at + 1) };
		});
};

/** True when no local branch is `name`, or was renamed from it: `commit` made on the
    checked-out branch itself does not make that one `name`. */
const isGoneHere = (
	name: string,
	commit: string,
	history: History,
): boolean => {
	if (history.tipOf(name) !== undefined) return false;
	const live = history.liveOf([name], commit);
	return live === undefined || live === history.branch;
};

/** True when no remote-tracking branch called `name` has a commit HEAD does not hold. */
const isMergedThere = (name: string, { head, history, remotes }: Merged) =>
	remotes()
		.filter(({ ref }) => ref.endsWith(`/${name}`))
		.every(({ commit }) => history.holds(head, commit));

const voidNote = ({ acceptance }: SliceView): string =>
	acceptance?.state === "void" ? `, acceptance void: ${acceptance.reason}` : "";

/** `<id> at <commit>` when the slice's accepted work is in HEAD and its build branch is
    gone, else null. */
const mergedSlice = (slice: SliceView, into: Merged): string | null => {
	const { build_branch: built } = slice;
	const commit = slice.acceptance?.commit ?? null;
	if (built === undefined || commit === null) return null;
	const { head, history } = into;
	const isMerged =
		isGoneHere(built, commit, history) &&
		history.holds(head, commit) &&
		isMergedThere(built, into);
	return isMerged ? `${slice.id} at ${short(commit)}${voidNote(slice)}` : null;
};

/** What says that every slice of `feature` is merged, or null when one is not. */
const mergedWork = (feature: FeatureView, into: Merged): string | null => {
	if (feature.slices.length === 0) return null;
	const merged = feature.slices.map((s) => mergedSlice(s, into));
	return merged.includes(null) ? null : merged.join("; ");
};

/** A Deferred Work section whose text only says there is none. */
const NONE = /^(?:[-*]\s*)?(?:none|n\/a)\.?$/i;

/** True when the feature's intent lists Deferred Work. */
const hasDeferred = (r: NextReads, { intent }: FeatureView): boolean => {
	const body = intent === null ? null : r.docAt(intent.file)?.body;
	const section = sectionsOf(body ?? "").find(
		({ title }) => title.toLowerCase() === "deferred work",
	);
	const text = (section?.lines ?? []).slice(1).join("\n").trim();
	return text !== "" && !NONE.test(text);
};

const leftOutLine = (
	r: NextReads,
	feature: FeatureView,
	work: string,
): string => {
	const deferred = hasDeferred(r, feature)
		? "its intent lists Deferred Work; "
		: "";
	return `feature ${feature.slug} left out: its accepted commits are in the history of ${r.branch} and their build branches are gone (${work}); ${deferred}pass --feature ${feature.slug} to read it anyway`;
};

/** `named` (the features that name the branch) without the finished ones, and one
    diagnostic for each feature left out. */
export const openFeatures = (
	r: NextReads,
	named: readonly FeatureView[],
): { readonly open: readonly FeatureView[]; readonly leftOut: string[] } => {
	const { head } = r;
	const all = { open: named, leftOut: [] };
	if (head === null || named.length === 0) return all;
	if (!isIntegrationBranch(r)) return all;
	const history = new History(r.read.repo);
	const into = { head, history, remotes: once(() => readRemotes(r.root)) };
	const leftOut: string[] = [];
	const open = named.filter((feature) => {
		const work = mergedWork(feature, into);
		if (work === null || isOwed(r, feature)) return true;
		leftOut.push(leftOutLine(r, feature, work));
		return false;
	});
	return { open, leftOut };
};
