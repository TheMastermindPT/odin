// call-context.ts: the slice file, base, candidate and patch a call to `odin preflight`,
// `packet`, `reprove-red` or `accept` did not give, worked out from the branch and the
// feature's slices as `odin status` reads them (status-read.ts, and the feature rule of
// `odin status --resolve`, status-resolve.ts). An argument given always wins; nothing is
// read when every needed one is given. What was worked out is told in one `context` line
// (contract.ts prints it as the first diagnostic), each part with where it came from:
//   slice      the feature naming the branch (no pending reconcile, as --resolve), then
//              its one unfinished slice whose `build_branch` is the branch, else the
//              slice the status next step names;
//   candidate  the head of the slice's `build_branch`, or the commit under a merge of the
//              target on top of it (target-merge.ts);
//   base       the accepted commit of the slice before it in the feature (or the accepted
//              fix of an earlier slice after it, fix-base.ts, or the merge of
//              the target that came right after it), or for the first slice the merge-base of the candidate with `origin/HEAD` and
//              `main`, those that exist, or the default branch without them
//              (integration-refs.ts), a stop when they differ (never `@{upstream}`:
//              a pushed feature branch's upstream is itself), or after it the newest
//              accepted commit of another feature on the branch (slice-start.ts);
//   patch      `git diff` base..candidate, written to `<git-common-dir>/odin/patches/
//              <base12>-<candidate12>/<feature>-<slice>.patch` (resolved commits only;
//              `odin clean` sweeps old ones).
// None or several candidates, an earlier slice with no accepted commit, a slice with no
// `build_branch`: the call stops as a broken usage result naming the candidates, the flag
// to pass and `next: none (...)`, never a guess (degrade-distinguishes-broken).
//
// Importable: fillContext.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { foundPath } from "../skills/_shared/main-checkout.mjs";
import { realArg, realPosix } from "../skills/_shared/real-path.mjs";
import { UsageError } from "./contract.ts";
import { pastFixes, workBefore } from "./fix-base.ts";
import { gitProblem, runGit } from "./git.ts";
import { integrationRefs, NO_REFS } from "./integration-refs.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import {
	acceptedElsewhere,
	sliceWork,
	startAfter,
	startPastOthers,
} from "./slice-start.ts";
import {
	type FeatureView,
	isSliceFinished,
	openSlices,
	type SliceView,
	stoodCommit,
} from "./status-artifacts.ts";
import { readStatus, type StatusRead } from "./status-read.ts";
import { branchFeature, currentSlice, openerOf } from "./status-resolve.ts";
import { targetMerges } from "./target-merge.ts";

export type Need = "slice-file" | "base" | "candidate" | "patch";
type Values = { readonly [N in Need]?: string | undefined };

export type Filled = {
	/** Every needed value, given or worked out. */
	readonly values: { readonly [N in Need]?: string };
	/** The context line (without its prefix), absent when nothing was worked out. */
	readonly context?: string;
	/** The needs that were worked out, not given. */
	readonly inferred: ReadonlySet<Need>;
};

type Place = {
	readonly feature: FeatureView;
	readonly slice: SliceView;
};

type Choice = { readonly value: string; readonly part: string };

const short = (sha: Rev): string => sha.slice(0, 7);

/** A stop: why the value cannot be worked out, the flag to pass instead, and the
    candidates to choose from. */
type Stop = {
	readonly why: string;
	readonly flag: string;
	readonly detail?: readonly string[];
};

const stop = ({ why, flag, detail = [] }: Stop) =>
	new UsageError(`${why}; pass ${flag}`, {
		detail,
		next: `none (pass ${flag}, or settle what is above first)`,
	});

const listed = (files: readonly string[]): string[] =>
	files.length === 0
		? ["candidate: none"]
		: files.map((file) => `candidate: ${file}`);

const unfinished = (slices: readonly SliceView[]): SliceView[] =>
	slices.filter((s) => !isSliceFinished(s));

/** The unfinished slices of every feature status reads, as the caller opens them. */
const unfinishedEverywhere = (read: StatusRead): string[] => {
	const { features } = read.parts;
	if (!Array.isArray(features)) return [];
	const open = openerOf(read);
	return features.flatMap((feature: FeatureView) =>
		unfinished(feature.slices).map((s) => open(s.file)),
	);
};

type Chosen = Place & { readonly part: string };

/** The one open slice of `feature` built on the branch (one that only a review fix voids
    waits for the others), the next step's slice when none is, or a stop listing the
    candidates. */
const sliceOf = (
	read: StatusRead,
	feature: FeatureView,
	flag: string,
): Chosen => {
	const open = openerOf(read);
	const { branch } = read.repo.facts;
	const building = openSlices(feature.slices).filter(
		(s) => s.build_branch === branch,
	);
	const why = "cannot work out the slice file";
	if (building.length > 1)
		throw stop({
			why: `${why}: ${building.length} unfinished slices of ${feature.slug} are built on ${branch}`,
			flag,
			detail: listed(building.map((s) => open(s.file))),
		});
	const [only] = building;
	if (only !== undefined)
		return {
			feature,
			slice: only,
			part: `slice ${open(only.file)} (from branch ${branch} build_branch)`,
		};
	const current = currentSlice(feature, read);
	if ("ok" in current && current.ok !== null)
		return {
			feature,
			slice: current.ok,
			part: `slice ${open(current.ok.file)} (from odin status next step)`,
		};
	throw stop({
		why: `${why}: no unfinished slice of ${feature.slug} is built on ${branch} or named by the next step`,
		flag,
		detail: listed(unfinished(feature.slices).map((s) => open(s.file))),
	});
};

/** The slice this branch works on, or a stop listing the candidates. */
const chooseSlice = (read: StatusRead, flag: string): Chosen => {
	const found = branchFeature(read);
	if ("why" in found)
		throw stop({
			why: `cannot work out the slice file: ${found.why}`,
			flag,
			detail: listed(unfinishedEverywhere(read)),
		});
	return sliceOf(read, found.ok, flag);
};

/** A slice file as the caller gave it, and the folder it was given from. */
type GivenFile = { readonly file: string; readonly cwd: string };

/** The feature slice the given file is, or a stop naming `flag`. */
const placeOfFile = (
	read: StatusRead,
	{ file, cwd }: GivenFile,
	flag: string,
): Place => {
	const abs = realPosix(realArg(file, cwd));
	const { features } = read.parts;
	for (const feature of Array.isArray(features) ? features : []) {
		const slice = feature.slices.find(
			(s: SliceView) => realPosix(join(read.home, s.file)) === abs,
		);
		if (slice) return { feature, slice };
	}
	throw stop({
		why: `cannot work out ${flag.split(" ")[0]}: ${file} is no slice of a feature odin status reads`,
		flag,
	});
};

/** One value to work out: what status read, the slice, and the flag to pass instead. */
type Step = {
	readonly read: StatusRead;
	readonly place: Place;
	readonly flag: string;
};

const git = (read: StatusRead, args: readonly string[]) =>
	runGit(read.repo.root, args);

/** The commit `ref` names, or null. */
const commitOf = (read: StatusRead, ref: Rev): string | null => {
	const run = git(read, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]);
	return run.ok ? run.stdout.trim() : null;
};

const candidateOf = ({ read, place: { slice }, flag }: Step): Choice => {
	const branch = slice.build_branch;
	const why = "cannot work out the candidate";
	if (branch === undefined)
		throw stop({
			why: `${why}: slice ${slice.id} records no build_branch`,
			flag,
		});
	const sha = commitOf(read, `refs/heads/${branch}`);
	if (sha === null)
		throw stop({
			why: `${why}: build_branch ${branch} of slice ${slice.id} is no local branch`,
			flag,
		});
	const merged = targetMerges(read.repo.root, sha);
	const own = merged?.work ?? sha;
	const under = merged === null ? "" : ", under the merge of the target";
	return {
		value: own,
		part: `candidate ${short(own)} (from branch ${branch}${under})`,
	};
};

/** A first slice's commit (a full id) in the repository at `root`. */
type FirstSlice = { readonly root: string; readonly candidate: string };

type MergeBase = { readonly ref: string; readonly sha: string };

/** The merge-base of `candidate` with each integration ref (integration-refs.ts), or why
    there is none (`hasNoRef` when the repository has no such ref at all); `passed` says, after a `;`, which other one was passed over and why, and `isHeld`
    that it was the candidate itself: the other branch already holds all of it. */
type Integration =
	| {
			readonly sha: string;
			readonly refs: readonly string[];
			readonly passed?: string;
			readonly isHeld?: boolean;
	  }
	| {
			readonly why: string;
			readonly hasNoRef?: boolean;
			readonly detail?: readonly string[];
	  };

const WHY_BASE = "cannot work out the base";

/** The merge-bases of `candidate` with the integration refs that exist, or why not. */
const mergeBases = ({
	root,
	candidate,
}: FirstSlice): readonly MergeBase[] | string => {
	const bases: MergeBase[] = [];
	for (const ref of integrationRefs(root)) {
		const run = runGit(root, ["merge-base", candidate, ref]);
		if (!run.ok)
			return `${WHY_BASE}: git merge-base with ${ref} failed: ${gitProblem(run)}`;
		bases.push({ ref, sha: run.stdout.trim() });
	}
	return bases;
};

const holds = (root: AbsPath, newer: MergeBase, older: MergeBase): boolean =>
	runGit(root, ["merge-base", "--is-ancestor", older.sha, newer.sha]).ok;

/** The base when the two merge-bases differ: the newer one, when it holds the other, as
    with a `main` that is not pushed or not pulled yet. When the newer one is the candidate
    itself the older one counts, so that the work on an unpushed `main` is still judged. */
const newerBase = (
	{ root, candidate }: FirstSlice,
	[a, b]: readonly [MergeBase, MergeBase],
): Integration => {
	const order = [
		[a, b],
		[b, a],
	] as const;
	const found = order.find(([newer, older]) => holds(root, newer, older));
	if (found === undefined)
		return {
			why: `${WHY_BASE}: the merge-bases with ${a.ref} (${short(a.sha)}) and ${b.ref} (${short(b.sha)}) differ, and neither holds the other`,
			detail: [a, b].map(({ ref, sha }) => `${sha} (merge-base with ${ref})`),
		};
	const [newer, older] = found;
	const isHeld = newer.sha === candidate;
	const [base, other] = isHeld ? [older, newer] : found;
	const why = isHeld
		? "is the candidate itself"
		: "is older, and the commits between the two are not judged";
	return {
		sha: base.sha,
		refs: [base.ref],
		passed: `; the one with ${other.ref} (${short(other.sha)}) ${why}`,
		isHeld,
	};
};

/** The base a first slice's `candidate` (a full commit id) is judged against, in the
    repository at `root`: its merge-base with each integration ref (integration-refs.ts),
    and one of them when they differ (newerBase). None, a failed git call, or two
    of which neither holds the other is a `why` (and the merge-bases as `detail`).
    The one rule; `odin next` reads it too, before any context lookup. */
export const integrationBase = (slice: FirstSlice): Integration => {
	const bases = mergeBases(slice);
	if (typeof bases === "string") return { why: bases };
	const [first, second] = bases;
	if (first === undefined)
		return {
			why: `${WHY_BASE}: ${NO_REFS}`,
			hasNoRef: true,
		};
	if (second !== undefined && second.sha !== first.sha)
		return newerBase(slice, [first, second]);
	return { sha: first.sha, refs: bases.map(({ ref }) => ref) };
};

/** Where the first slice of `step` starts after the accepted slices of other features on
    its branch (slice-start.ts startPastOthers), or null; a stop when it has no commit. */
const pastOthers = (
	{ read, place: { feature, slice }, flag }: Step,
	range: Revisions,
): Choice | null => {
	const text = readFileSync(join(read.home, slice.file), "utf-8");
	const start = startPastOthers(read.repo.root, range, {
		accepted: acceptedElsewhere(read.parts.features, feature.slug),
		own: [slice.acceptance?.commit ?? ""],
		work: sliceWork({ slug: feature.slug, file: slice.file, text }),
	});
	if (start === null) return null;
	if (start.sha === commitOf(read, range.candidate))
		throw stop({
			why: `${WHY_BASE}: no commit follows the acceptance of slice ${start.after} on this branch`,
			flag,
		});
	return {
		value: start.sha,
		part: `base ${short(start.sha)} (from the acceptance of slice ${start.after} on this branch)`,
	};
};

/** The base of a first slice (integrationBase, or pastOthers), or a stop naming the flag. */
const firstBase = (step: Step, candidate: Rev): Choice => {
	const { read, flag } = step;
	const found = integrationBase({ root: read.repo.root, candidate });
	if ("why" in found)
		throw stop({
			why: found.why,
			flag,
			...(found.detail ? { detail: listed(found.detail) } : {}),
		});
	if (found.sha === candidate)
		throw stop({
			why: `${WHY_BASE}: the merge-base with ${found.refs[0]} is the candidate itself`,
			flag,
		});
	const past = pastOthers(step, { base: found.sha, candidate });
	if (past !== null) return past;
	return {
		value: found.sha,
		part: `base ${short(found.sha)} (from merge-base with ${found.refs.join(" and ")}${found.passed ?? ""})`,
	};
};

/** The base of a slice whose earlier one was accepted at `accepted`. */
const laterBase = (
	{ read, place: { feature, slice } }: Step,
	accepted: Rev,
	candidate: Rev,
): Choice => {
	const isCommit = commitOf(read, candidate) !== null;
	const { root } = read.repo;
	const index = feature.slices.indexOf(slice);
	const fixed = isCommit
		? pastFixes(root, {
				base: accepted,
				candidate,
				...workBefore(feature.slices, index),
			})
		: accepted;
	const base = isCommit
		? startAfter(
				root,
				{ base: fixed, candidate, accepted: [] },
				sliceWork({
					slug: feature.slug,
					file: slice.file,
					text: readFileSync(join(read.home, slice.file), "utf-8"),
				}),
			)
		: fixed;
	const earlier = feature.slices[index - 1];
	const after = [
		fixed === accepted ? "" : ", after the review fix of an earlier slice",
		base === fixed ? "" : ", after the merge of the target",
	].join("");
	return {
		value: base,
		part: `base ${short(base)} (from slice ${earlier?.id} acceptance${after})`,
	};
};

const baseOf = (step: Step, candidate: Rev): Choice => {
	const { slices } = step.place.feature;
	const earlier = slices[slices.indexOf(step.place.slice) - 1];
	if (earlier === undefined) return firstBase(step, candidate);
	const { acceptance } = earlier;
	const stood = stoodCommit(earlier);
	if (stood !== null) return laterBase(step, stood, candidate);
	const state = acceptance?.state ?? "no acceptance record";
	throw new UsageError(
		`cannot work out the base: the earlier slice ${earlier.id} has no accepted commit (${state}); pass ${step.flag}`,
		{
			next: `none (the developer accepts slice ${earlier.id} first, or pass ${step.flag.split(" ")[0]} <its gate-passed commit>)`,
		},
	);
};

type Revisions = { readonly base: string; readonly candidate: string };

/** A name part safe in a file name: anything but letters, digits, `.`, `_` and `-`
    becomes `_`. */
const safeName = (text: string): string => text.replace(/[^\w.-]/g, "_");

/** Both revisions as full commits, or a stop naming the flag. */
const resolved = ({ read, flag }: Step, revisions: Revisions): Revisions => {
	const [base, candidate] = [revisions.base, revisions.candidate].map((rev) => {
		const sha = commitOf(read, rev);
		if (sha === null)
			throw stop({
				why: `cannot write the patch: ${rev} names no commit`,
				flag,
			});
		return sha;
	});
	return { base: base ?? "", candidate: candidate ?? "" };
};

/** The patch base..candidate, written to
    `<git-common-dir>/odin/patches/<base12>-<candidate12>/<feature>-<slice>.patch`: the
    folder is named by the resolved commits only, so no ref can name another path. */
const patchOf = (step: Step, revisions: Revisions): Choice => {
	const { read, place, flag } = step;
	const { base, candidate } = resolved(step, revisions);
	if (base === candidate)
		throw stop({
			why: `cannot write the patch: base ${revisions.base} and candidate ${revisions.candidate} are one commit`,
			flag,
		});
	const common = git(read, [
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
	]);
	const diff = git(read, [
		"diff",
		"--no-color",
		"--no-ext-diff",
		"--binary",
		base,
		candidate,
	]);
	if (!common.ok || !diff.ok)
		throw stop({
			why: `cannot write the patch: git failed: ${gitProblem(common.ok ? diff : common)}`,
			flag,
		});
	const folder = `${base.slice(0, 12)}-${candidate.slice(0, 12)}`;
	const name = `${safeName(place.feature.slug)}-${safeName(place.slice.id)}.patch`;
	const path = realPosix(
		join(common.stdout.trim(), "odin", "patches", folder, name),
	);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, diff.stdout);
	return {
		value: path,
		part: `patch ${path} (written from git diff ${short(base)}..${short(candidate)})`,
	};
};

const FLAGS: { readonly [N in Need]: string } = {
	"slice-file": "--slice-file <path>",
	base: "--base <rev>",
	candidate: "--candidate <rev>",
	patch: "--patch <path>",
};

export type Flags = { readonly [N in Need]?: string };

/** Works the missing values out in order, each from those before it. */
class Lookup {
	readonly parts: string[] = [];
	readonly inferred = new Set<Need>();
	readonly values: { [N in Need]?: string };
	readonly place: Place;
	readonly read: StatusRead;
	readonly flags: { readonly [N in Need]: string };

	constructor(
		read: StatusRead,
		given: Values,
		flags: { readonly [N in Need]: string },
		cwd: string,
	) {
		this.read = read;
		this.flags = flags;
		this.values = { ...given };
		const file = given["slice-file"];
		if (file !== undefined) {
			const first = (Object.keys(FLAGS) as Need[]).find(
				(need) => given[need] === undefined,
			);
			this.place = placeOfFile(read, { file, cwd }, flags[first ?? "base"]);
			return;
		}
		const chosen = chooseSlice(read, flags["slice-file"]);
		this.place = chosen;
		this.told(
			"slice-file",
			realPosix(join(read.home, chosen.slice.file)),
			chosen.part,
		);
	}

	told(need: Need, value: string, part: string): void {
		this.parts.push(part);
		this.inferred.add(need);
		this.values[need] = value;
	}

	/** The value of `need`: given, else `work`'s, told and kept. */
	take(need: Need, work: (step: Step) => Choice): string {
		const given = this.values[need];
		if (given !== undefined) return given;
		const step = { read: this.read, place: this.place, flag: this.flags[need] };
		const { value, part } = work(step);
		this.told(need, value, part);
		return value;
	}
}

/** Fills the revisions and patch `wants` asks for, in their order. */
const fillRevisions = (lookup: Lookup, wants: ReadonlySet<Need>): void => {
	const needsBase = wants.has("base") || wants.has("patch");
	if (!needsBase && !wants.has("candidate")) return;
	const candidate = lookup.take("candidate", candidateOf);
	if (!needsBase) return;
	const base = lookup.take("base", (step) => baseOf(step, candidate));
	if (wants.has("patch"))
		lookup.take("patch", (step) => patchOf(step, { base, candidate }));
};

/** What status reads in `cwd`; a folder it cannot read (no repository) is a stop
    naming the flag of the first value missing. */
const statusOf = (
	cwd: string,
	flags: { readonly [N in Need]: string },
	needs: readonly Need[],
	given: Values,
): StatusRead => {
	try {
		return readStatus(cwd);
	} catch (error) {
		const need = needs.find((n) => given[n] === undefined) ?? "slice-file";
		const why = error instanceof Error ? error.message : String(error);
		throw stop({
			why: `cannot work out ${flags[need].split(" ")[0]}: ${why.split("\n")[0]}`,
			flag: flags[need],
		});
	}
};

/** `values` with the files it names found (main-checkout.mjs foundPath). */
const withFiles = (values: Values, cwd: string): Values => {
	const found = (need: Need) => {
		const file = values[need];
		return file === undefined ? {} : { [need]: foundPath(file, cwd) };
	};
	return { ...values, ...found("slice-file"), ...found("patch") };
};

/** The `needs` of a call that gave `asked` (from `cwd`), the missing ones worked out;
    throws a UsageError naming the flag to pass (`flags` renames a command's own) when one
    cannot be. A `.odin/` file given that is only in the main checkout is found there. */
export const fillContext = (
	cwd: string,
	asked: Values,
	needs: readonly Need[],
	flags: Flags = {},
): Filled => {
	const given = withFiles(asked, cwd);
	if (needs.every((need) => given[need] !== undefined))
		return { values: given, inferred: new Set() };
	const all = { ...FLAGS, ...flags };
	const lookup = new Lookup(statusOf(cwd, all, needs, given), given, all, cwd);
	fillRevisions(lookup, new Set(needs));
	return {
		values: lookup.values,
		inferred: lookup.inferred,
		...(lookup.parts.length > 0 ? { context: lookup.parts.join("; ") } : {}),
	};
};
