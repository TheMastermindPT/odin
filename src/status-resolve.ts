// status-resolve.ts — `odin status --resolve [<slice>]`: the one feature and slice a
// skill called with no artifact path works on, or one line saying why there is none.
// It reads through readStatus (status-read.ts), so the home, feature and branch rules
// are plain status's. It resolves only when all of these hold:
//   1. HEAD is on a branch, and exactly one feature names that branch, in its `intent.md`
//      (`branch:`) or in a slice file (`build_branch:`);
//   2. no reconcile is pending (`parts.next.action` is not `reconcile`);
//   3. with a `<slice>` argument, exactly one slice file of that feature matches it:
//      an exact slice id first, else `s<N>` or `<N>` for slice number N (the `<NN>-`
//      file prefix). A partial match is never used.
// Without an argument the slice is the one the next step names, when it names one of
// the feature's slice files; else it is left out. A pending reconcile is told before
// the features are counted, since a part that could not be read can hide a feature.
// Nothing here sorts by or reads a file time: features naming the branch are counted
// and listed by name, and slices are matched by name only. `intent` and `slice_file`
// are repo-relative when home is the worktree; when a linked worktree reads the main
// checkout's `.odin/`, they are absolute, so they open from the worktree.

import { basename, join } from "node:path";
import { DETACHED } from "../skills/_shared/cycles.mjs";
import { SLICE_FILE_NAME } from "./packet-input.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";
import { readStatus, type StatusRead } from "./status-read.ts";

type Resolved = {
	readonly feature: string;
	readonly intent: string;
	readonly slice?: string;
	readonly slice_file?: string;
};

export type ResolveData =
	| { readonly mode: "resolve"; readonly resolved: Resolved }
	| { readonly mode: "resolve"; readonly resolved: null; readonly why: string };

export type Found<T> = { readonly ok: T } | { readonly why: string };

const SHORT_ID = /^s?(\d+)$/;

const numberOf = (slice: SliceView): number | null => {
	const m = SLICE_FILE_NAME.exec(basename(slice.file));
	return m ? Number(m[1]) : null;
};

/** The slices `arg` names: those with that exact id, else that slice number. */
const matching = (feature: FeatureView, arg: string): readonly SliceView[] => {
	const exact = feature.slices.filter((slice) => slice.id === arg);
	if (exact.length > 0) return exact;
	const short = SHORT_ID.exec(arg);
	if (!short) return [];
	const n = Number(short[1]);
	return feature.slices.filter((slice) => numberOf(slice) === n);
};

export const namedSlice = (
	feature: FeatureView,
	arg: string,
): Found<SliceView> => {
	const found = matching(feature, arg);
	const [only, ...rest] = found;
	if (only === undefined) return { why: `no slice ${arg} in ${feature.slug}` };
	if (rest.length > 0)
		return {
			why: `${arg} matches ${found.length} slices: ${found.map((s) => s.id).join(", ")}`,
		};
	return { ok: only };
};

/** The slice the next step names, or none. */
export const currentSlice = (
	feature: FeatureView,
	read: StatusRead,
): Found<SliceView | null> => ({
	ok:
		feature.slices.find((slice) => slice.file === read.parts.next.target) ??
		null,
});

/** The one feature naming the branch, or why there is not exactly one. */
export const branchFeature = (read: StatusRead): Found<FeatureView> => {
	const { branch } = read.repo.facts;
	if (branch === DETACHED) return { why: "HEAD is detached" };
	const first = read.reconcile[0];
	if (read.parts.next.action === "reconcile" && first)
		return { why: `a reconcile is pending: ${first.target}: ${first.reason}` };
	const slugs = read.picked.onBranch.map((f) => f.slug).sort();
	const [only] = read.picked.onBranch;
	if (only === undefined) return { why: `no feature names branch ${branch}` };
	if (slugs.length > 1)
		return {
			why: `${slugs.length} features name branch ${branch}: ${slugs.join(", ")}`,
		};
	return { ok: only };
};

/** A home-relative path as the caller opens it: unchanged when home is the worktree,
    else absolute under the home (a linked worktree reading the main checkout). */
export const openerOf =
	(read: StatusRead) =>
	(file: string): string =>
		read.home === read.repo.root
			? file
			: join(read.home, file).replaceAll("\\", "/");

const resolvedOf = (
	feature: FeatureView,
	slice: SliceView | null,
	read: StatusRead,
): Resolved => {
	const open = openerOf(read);
	return {
		feature: feature.slug,
		intent: open(feature.intent?.file ?? `${feature.path}/intent.md`),
		...(slice ? { slice: slice.id, slice_file: open(slice.file) } : {}),
	};
};

/** `odin status --resolve [<slice>]` for the worktree at `cwd`: its data and the
    diagnostics plain status would give. Throws outside a repository. */
export const readResolve = (
	cwd: string,
	arg: string | undefined,
): { data: ResolveData; diagnostics: readonly string[] } => {
	const read = readStatus(cwd);
	const none = (why: string) => ({
		data: { mode: "resolve", resolved: null, why } as const,
		diagnostics: read.diagnostics,
	});
	const feature = branchFeature(read);
	if ("why" in feature) return none(feature.why);
	const slice =
		arg === undefined
			? currentSlice(feature.ok, read)
			: namedSlice(feature.ok, arg);
	if ("why" in slice) return none(slice.why);
	return {
		data: { mode: "resolve", resolved: resolvedOf(feature.ok, slice.ok, read) },
		diagnostics: read.diagnostics,
	};
};
