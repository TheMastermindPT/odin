// overlap-side.ts: one feature's worktree as the pair check (overlap-pairs.ts) reads it:
//   feature   the one its branch names (status-read.ts pickNamed), unless finished: every
//             slice is, and `later_slices` of its intent names no other;
//   files     those its branch changed since its merge-base with the default branch
//             (`origin/HEAD`, else `main`, else `master`; `git diff --name-only`), those
//             changed and not committed yet, the new files git does not track (ignored
//             ones aside), and those its approved slices that are not built yet declare
//             (status-fleet.ts sliceWriteSet);
//   designed  whether the feature has a slice that is approved or built: a draft says
//             nothing yet.
// What cannot be read, and a slice that declares a folder or a pattern, is its `problem`,
// which makes every pair with it "cannot tell yet". Every git call is a read.
//
// Importable: readSide, isActive, isOver, SideRead.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { laterSlices } from "../skills/_shared/later-slices.mjs";
import { gitProblem, nulFields } from "./git.ts";
import { laterSlice } from "./next-parts.ts";
import type { Side } from "./overlap-kinds.ts";
import type { AbsPath } from "./packet-types.ts";
import {
	type FeatureView,
	isApproved,
	isFinished,
	isSliceFinished,
	type SliceView,
	stoodCommit,
} from "./status-artifacts.ts";
import { sliceWriteSet } from "./status-fleet.ts";
import { readGit } from "./status-git.ts";
import type { StatusRead } from "./status-read.ts";

export type SideRead = Side & { readonly tip: string | null };

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const DEFAULTS = [
	["origin/HEAD", "refs/remotes/origin/HEAD"],
	["main", "refs/heads/main"],
	["master", "refs/heads/master"],
] as const;

/** The default branch, by name, or null when the repository has none of them. */
const defaultRef = (root: AbsPath): string | null => {
	for (const [ref, full] of DEFAULTS)
		if (readGit(root, ["rev-parse", "--verify", "--quiet", full]).ok)
			return ref;
	return null;
};

/** The paths `git ...args` lists (`-z`); throws with git's reason. */
const listed = (root: AbsPath, args: readonly string[]): string[] => {
	const run = readGit(root, [...args, "-z"]);
	if (!run.ok) throw new Error(`git ${args[0]} failed: ${gitProblem(run)}`);
	return nulFields(run.stdout);
};

/** The files changed since the merge-base with the default branch, committed or not,
    and the new files git does not track; throws why not. */
const branchChanges = (root: AbsPath): string[] => {
	const ref = defaultRef(root);
	if (ref === null)
		throw new Error("no origin/HEAD, main or master to compare with");
	const base = readGit(root, ["merge-base", "HEAD", ref]);
	if (!base.ok)
		throw new Error(`no merge-base with ${ref}: ${gitProblem(base)}`);
	return [
		...listed(root, ["diff", "--name-only", base.stdout.trim()]),
		...listed(root, ["ls-files", "--others", "--exclude-standard"]),
	];
};

const isWaiting = (slice: SliceView): boolean =>
	isApproved(slice.approval) &&
	!isSliceFinished(slice) &&
	stoodCommit(slice) === null;

/** The files the approved slices of `feature` that are not built yet declare; throws
    when one of them declares what is no one file. */
const declaredOf = (
	read: StatusRead,
	feature: FeatureView,
	diagnostics: string[],
): string[] =>
	feature.slices.filter(isWaiting).flatMap((slice) => {
		const name = `${read.repo.root}: write-set of ${slice.file}`;
		const { files, left } = sliceWriteSet(read, slice, name, diagnostics);
		if (left.length > 0)
			throw new Error(
				`${slice.file} declares what is no one file: ${left.join("; ")}`,
			);
		return files;
	});

/** The slices that the intent `file` plans after the first one. */
const plannedIn =
	(home: AbsPath) =>
	(file: string): readonly string[] => {
		const text = readFileSync(join(home, file), "utf-8");
		const { fm } = splitFrontmatter(text.replace(/^\uFEFF/, ""));
		return laterSlices(fm.later_slices);
	};

/** Whether the intent of `feature` plans a slice that has no file yet, as `odin next`
    reads it. An intent that cannot be read may plan one. */
const hasSliceOwed = ({ home }: StatusRead, feature: FeatureView): boolean => {
	try {
		return laterSlice({ laterSlicesOf: plannedIn(home) }, feature) !== null;
	} catch {
		return true;
	}
};

/** Whether `feature` is over: every slice is finished, and its intent plans no other. */
export const isOver = (read: StatusRead, feature: FeatureView): boolean =>
	isFinished(feature) && !hasSliceOwed(read, feature);

/** The feature the branch of `read` names, unless it is over. */
const featureOf = (read: StatusRead): FeatureView | null => {
	const { current, currentBy } = read.picked;
	if (current === null || currentBy !== "branch") return null;
	return isOver(read, current) ? null : current;
};

/** A slice that says something: approved, or built. */
const isDesigned = (slice: SliceView): boolean =>
	isApproved(slice.approval) ||
	slice.acceptance !== undefined ||
	isSliceFinished(slice);

/** The full id of HEAD, or null before the first commit. */
const tipOf = ({ repo }: StatusRead): string | null => {
	if (repo.facts.head.status !== "ok") return null;
	const run = readGit(repo.root, ["rev-parse", "HEAD"]);
	return run.ok ? run.stdout.trim() : null;
};

/** Whether the worktree read as `read` works on a feature now. */
export const isActive = (read: StatusRead): boolean => featureOf(read) !== null;

/** The worktree at `path`, read as `read`, for the pair check; `diagnostics` gets what
    it left out. */
export const readSide = (
	path: AbsPath,
	read: StatusRead,
	diagnostics: string[],
): SideRead => {
	const feature = featureOf(read);
	const branch = read.repo.facts.branch;
	const at = { path, branch, tip: tipOf(read), feature: feature?.slug ?? null };
	if (feature === null)
		return { ...at, designed: false, files: [], problem: null };
	const designed = feature.slices.some(isDesigned);
	try {
		const files = [
			...branchChanges(read.repo.root),
			...declaredOf(read, feature, diagnostics),
		];
		return {
			...at,
			designed,
			files: [...new Set(files)].sort(),
			problem: null,
		};
	} catch (error) {
		return { ...at, designed, files: [], problem: messageOf(error) };
	}
};
