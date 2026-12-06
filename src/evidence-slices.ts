// evidence-slices.ts — which commit of the range is which slice's, for `odin evidence`.
//
// The slices are the feature's `.odin/artifacts/features/<slug>/slices/NN-*.md` files
// tracked at head: the feature is `--feature`, else the one `odin status` picks. None
// tracked (`.odin/` gitignored in CI) is `not run (no tracked feature slices in
// checkout)`, never broken. Slice and fix commits are told apart by commit-marks.mjs,
// the reading pr-summary.mjs shares. Per slice file the first rule that hits wins:
//   (a) a `Contract:` evidence paragraph names the slice file or its id;
//   (b) the slice id or file stem is a whole word of the subject;
//   (c) exactly one slice file and one slice commit;
// else `not run (slice commit not matched in base..head)`. Several matched commits
// must be contiguous in the range (the last is the candidate, the first's parent the
// base), else `uncertain (slice spans non-contiguous commits)`; a commit several slices
// match leaves each `uncertain (commit <sha> matches <n> slices)`.
// Each contract is read at the range head (`git show <head>:<path>`), never from the
// working tree. A slice's base is always its first commit's first parent, so a branch
// that merged the advanced target back in still places it; a first commit with no
// parent is `broken (slice commit <sha> has no parent to base it on)`.

import { basename } from "node:path";
import {
	commitsSince,
	evidenceOf,
	type RangeCommit,
	reviewOf,
} from "../skills/_shared/commit-marks.mjs";
import { contractSections } from "../skills/_shared/test-contract.mjs";
import type { Range } from "./evidence-range.ts";
import { type Outcome, outcome } from "./evidence-types.ts";
import { gitProblem, nulFields, runGit } from "./git.ts";
import { readArtifacts } from "./status-artifacts.ts";
import { pickFeature } from "./status-read.ts";

const FEATURES = ".odin/artifacts/features/";
const SLICE_PATH =
	/^\.odin\/artifacts\/features\/([^/]+)\/slices\/(\d+)-[^/]*\.md$/;

type SliceFile = {
	/** Repository path. */
	readonly file: string;
	readonly stem: string;
	/** Its one Test Contract id, or null with `idProblem` saying why. */
	readonly id: string | null;
	readonly idProblem: string | null;
};

export type Matched = {
	readonly slice: SliceFile;
	readonly commits: readonly RangeCommit[];
	readonly base: string;
	readonly candidate: string;
};

export type SliceMatch =
	| ({ readonly matched: true } & Matched)
	| {
			readonly matched: false;
			readonly slice: SliceFile;
			readonly outcome: Outcome;
	  };

export type Slices =
	| {
			readonly feature: string;
			readonly matches: readonly SliceMatch[];
			readonly commits: readonly RangeCommit[];
	  }
	| { readonly feature: string | null; readonly notRun: string };

const NO_TRACKED = "no tracked feature slices in checkout";
const NOT_MATCHED = "slice commit not matched in base..head";

/** Every tracked feature slice path at head. */
const trackedSlices = (range: Range): string[] => {
	const run = runGit(range.root, [
		"ls-tree",
		"-r",
		"-z",
		"--name-only",
		range.head,
		"--",
		FEATURES,
	]);
	if (!run.ok) throw new Error(`git ls-tree failed: ${gitProblem(run)}`);
	return nulFields(run.stdout).filter((path) => SLICE_PATH.test(path));
};

const sliceSlug = (path: string): string => SLICE_PATH.exec(path)?.[1] ?? "";

/** The feature `odin status` would pick on this branch, or null. */
const currentFeature = (range: Range): string | null => {
	const { features } = readArtifacts(range.root);
	const picked = pickFeature(features, range.branch ?? "");
	return picked.current?.slug ?? null;
};

/** The slice file's contract id, read at the range head (never the working tree). */
const sliceFileOf = (range: Range, file: string): SliceFile => {
	const stem = basename(file, ".md");
	const shown = runGit(range.root, ["show", `${range.head}:${file}`]);
	if (!shown.ok)
		return {
			file,
			stem,
			id: null,
			idProblem: `cannot read ${file} at ${range.head.slice(0, 12)} (${gitProblem(shown)})`,
		};
	const ids = contractSections(shown.stdout).map((s) => s.id);
	if (ids.length === 1 && ids[0] !== undefined)
		return { file, stem, id: ids[0], idProblem: null };
	return {
		file,
		stem,
		id: null,
		idProblem: `${ids.length} Test Contract sections in ${file}`,
	};
};

const escapeRegExp = (text: string): string =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** True when `word` stands as a whole word of `text` (any case). */
const hasWord = (text: string, word: string | null): boolean =>
	word !== null &&
	new RegExp(`(?<![\\w-])${escapeRegExp(word)}(?![\\w-])`, "i").test(text);

/** True when a `Contract:` paragraph of `message` names the slice. */
const contractNames = (message: string, slice: SliceFile): boolean =>
	evidenceOf(message)
		.filter((para) => para.startsWith("Contract:"))
		.some(
			(para) =>
				para.includes(slice.file) ||
				para.includes(basename(slice.file)) ||
				hasWord(para, slice.id) ||
				hasWord(para, slice.stem),
		);

const subjectNames = (message: string, slice: SliceFile): boolean => {
	const subject = message.split("\n")[0] ?? "";
	return hasWord(subject, slice.id) || hasWord(subject, slice.stem);
};

/** The slice commits the first rule that hits gives `slice`. */
const candidatesOf = (
	slice: SliceFile,
	sliceCommits: readonly RangeCommit[],
	sliceCount: number,
): RangeCommit[] => {
	const byContract = sliceCommits.filter((c) =>
		contractNames(c.message, slice),
	);
	if (byContract.length > 0) return byContract;
	const bySubject = sliceCommits.filter((c) => subjectNames(c.message, slice));
	if (bySubject.length > 0) return bySubject;
	return sliceCount === 1 && sliceCommits.length === 1 ? [...sliceCommits] : [];
};

/** The first parent of `sha`, or null when it has none git can name. */
const parentOf = (range: Range, sha: string): string | null => {
	const run = runGit(range.root, ["rev-parse", "--verify", "-q", `${sha}^`]);
	return run.ok ? run.stdout.trim() : null;
};

/** What every slice's match reads: the range, all its commits (oldest first) and how
    many slices claim each commit. */
type MatchContext = {
	readonly range: Range;
	readonly all: readonly RangeCommit[];
	readonly claimed: ReadonlyMap<string, number>;
};

/** One slice's match from its candidate commits. */
const matchOf = (
	{ range, all, claimed }: MatchContext,
	slice: SliceFile,
	picked: readonly RangeCommit[],
): SliceMatch => {
	const fail = (state: Outcome["state"], why: string): SliceMatch => ({
		matched: false,
		slice,
		outcome: outcome(state, why),
	});
	if (picked.length === 0) return fail("not run", NOT_MATCHED);
	const shared = picked.find((c) => (claimed.get(c.sha) ?? 0) > 1);
	if (shared !== undefined)
		return fail(
			"uncertain",
			`commit ${shared.short} matches ${claimed.get(shared.sha)} slices`,
		);
	const at = picked.map((c) => all.indexOf(c));
	if (at.some((index, i) => i > 0 && index !== (at[i - 1] ?? -2) + 1))
		return fail("uncertain", "slice spans non-contiguous commits");
	const first = picked[0] as RangeCommit;
	const last = picked[picked.length - 1] as RangeCommit;
	const base = parentOf(range, first.sha);
	if (base === null)
		return fail(
			"broken",
			`slice commit ${first.short} has no parent to base it on`,
		);
	return { matched: true, slice, commits: picked, base, candidate: last.sha };
};

/** Each slice file's match among `commits` (oldest first). */
const matchSlices = (
	range: Range,
	slices: readonly SliceFile[],
	commits: readonly RangeCommit[],
): SliceMatch[] => {
	const sliceCommits = commits.filter((c) => reviewOf(c) === null);
	const picked = slices.map((s) =>
		candidatesOf(s, sliceCommits, slices.length),
	);
	const claimed = new Map<string, number>();
	for (const c of picked.flat())
		claimed.set(c.sha, (claimed.get(c.sha) ?? 0) + 1);
	const context = { range, all: commits, claimed };
	return slices.map((slice, i) => matchOf(context, slice, picked[i] ?? []));
};

/** The feature's slices and their matches in the range, or why none can be read. */
export const readSlices = (
	range: Range,
	feature: string | undefined,
): Slices => {
	const tracked = trackedSlices(range);
	const slug = feature ?? currentFeature(range);
	if (tracked.length === 0) return { feature: slug, notRun: NO_TRACKED };
	if (slug === null) return { feature: null, notRun: "no feature" };
	const own = tracked.filter((path) => sliceSlug(path) === slug).sort();
	if (own.length === 0) return { feature: slug, notRun: NO_TRACKED };
	const commits = commitsSince(range.root, range.mergeBase, range.head);
	const files = own.map((file) => sliceFileOf(range, file));
	return {
		feature: slug,
		commits,
		matches: matchSlices(range, files, commits),
	};
};
