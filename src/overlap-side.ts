// overlap-side.ts: one feature's worktree as the pair check (overlap.ts) reads it:
//   feature   the one its branch names (status-read.ts pickNamed), else none;
//   files     those its branch changed since its merge-base with the default branch
//             (`origin/HEAD`, else `main`, else `master`; `git diff --name-only`), and
//             those its approved slices that are not built yet declare by name
//             (status-fleet.ts concreteWriteSet);
//   designed  whether the feature has a slice file at all.
// What cannot be read is its `problem`, which makes every pair with it "cannot tell yet".
// Every git call is a read.
//
// Importable: readSide, isActive.

import { gitProblem, nulFields } from "./git.ts";
import type { Side } from "./overlap-kinds.ts";
import {
	type FeatureView,
	isApproved,
	isFinished,
	isSliceFinished,
} from "./status-artifacts.ts";
import { concreteWriteSet } from "./status-fleet.ts";
import { readGit } from "./status-git.ts";
import { pickNamed, readStatus, type StatusRead } from "./status-read.ts";

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

const DEFAULTS = [
	["origin/HEAD", "refs/remotes/origin/HEAD"],
	["main", "refs/heads/main"],
	["master", "refs/heads/master"],
] as const;

/** The default branch, by name, or null when the repository has none of them. */
const defaultRef = (root: string): string | null => {
	for (const [ref, full] of DEFAULTS)
		if (readGit(root, ["rev-parse", "--verify", "--quiet", full]).ok)
			return ref;
	return null;
};

/** The files HEAD changed since its merge-base with the default branch; throws why not. */
const branchChanges = (root: string): string[] => {
	const ref = defaultRef(root);
	if (ref === null)
		throw new Error("no origin/HEAD, main or master to compare with");
	const base = readGit(root, ["merge-base", "HEAD", ref]);
	if (!base.ok)
		throw new Error(`no merge-base with ${ref}: ${gitProblem(base)}`);
	const diff = readGit(root, [
		"diff",
		"--name-only",
		"-z",
		base.stdout.trim(),
		"HEAD",
	]);
	if (!diff.ok) throw new Error(`git diff failed: ${gitProblem(diff)}`);
	return nulFields(diff.stdout);
};

/** The files the approved slices of `feature` that are not built yet declare. */
const declaredOf = (
	read: StatusRead,
	feature: FeatureView,
	diagnostics: string[],
): string[] =>
	feature.slices
		.filter((s) => isApproved(s.approval) && !isSliceFinished(s))
		.flatMap((slice) =>
			concreteWriteSet(
				read,
				slice,
				`${read.repo.root}: write-set of ${slice.file}`,
				diagnostics,
			),
		);

/** The feature the branch of `read` names, unless it is finished. */
const featureOf = (read: StatusRead): FeatureView | null => {
	const { current, currentBy } = read.picked;
	if (current === null || currentBy !== "branch") return null;
	return isFinished(current) ? null : current;
};

/** The full id of HEAD, or null before the first commit. */
const tipOf = ({ repo }: StatusRead): string | null => {
	if (repo.facts.head.status !== "ok") return null;
	const run = readGit(repo.root, ["rev-parse", "HEAD"]);
	return run.ok ? run.stdout.trim() : null;
};

/** Whether the worktree read as `read` works on a feature now. */
export const isActive = (read: StatusRead): boolean => featureOf(read) !== null;

/** The worktree at `path`, read for the pair check; `diagnostics` gets what it left out. */
export const readSide = (
	path: string,
	diagnostics: string[],
	read: StatusRead = readStatus(path, pickNamed),
): Side & { readonly tip: string | null } => {
	const feature = featureOf(read);
	const branch = read.repo.facts.branch;
	const tip = tipOf(read);
	const at = { path, branch, tip, feature: feature?.slug ?? null };
	if (feature === null)
		return { ...at, designed: false, files: [], problem: null };
	try {
		const files = [
			...branchChanges(read.repo.root),
			...declaredOf(read, feature, diagnostics),
		];
		const designed = feature.slices.length > 0;
		return {
			...at,
			designed,
			files: [...new Set(files)].sort(),
			problem: null,
		};
	} catch (error) {
		return { ...at, designed: false, files: [], problem: messageOf(error) };
	}
};
