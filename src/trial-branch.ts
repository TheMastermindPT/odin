// trial-branch.ts: where a trial slice stands (run-trial.ts): its file, its own branch and
// the one of the feature, and the few git calls that opening and ending one share. The
// `build_branch` line of the slice file is all that names a trial, so whoever makes, moves
// or removes its branch writes that line too.
//
// Importable: TrialPlace, placeOf, trialsIn, isBranch, isOldTrial, writeBranch, must,
// refuseUncommitted.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gitProblem, runGit } from "./git.ts";
import { replaceFile } from "./odin-dir.ts";
import type { AbsPath, Markdown } from "./packet-types.ts";
import { Stopped } from "./run-step.ts";
import { uncommittedIn } from "./run-uncommitted.ts";
import { type SliceView, TRIAL } from "./status-artifacts.ts";
import { readStatus } from "./status-read.ts";

/** A slice of the feature on the branch checked out, and what is around it. */
export type TrialPlace = {
	readonly slug: string;
	readonly slice: SliceView;
	/** The slice before it; undefined for the first. */
	readonly before: SliceView | undefined;
	/** The slice file (absolute). */
	readonly file: AbsPath;
	/** The branch checked out. */
	readonly branch: string;
	/** The branch of the feature: that of the nearest slice before it that is no trial;
	    undefined when none has one. */
	readonly home: string | undefined;
};

const isTrialName = (branch: string | undefined): branch is string =>
	branch?.startsWith(TRIAL) === true;

const placesIn = (root: AbsPath): readonly TrialPlace[] => {
	const { observed, home: odin, repo } = readStatus(root);
	const { feature } = observed;
	if (feature === null) return [];
	const { slug, slices } = feature;
	return slices.map((slice, i) => ({
		...{ slug, slice, before: slices[i - 1] },
		...{ file: join(odin, slice.file), branch: repo.facts.branch },
		home: slices
			.slice(0, i)
			.map(({ build_branch }) => build_branch)
			.findLast((name) => name !== undefined && !isTrialName(name)),
	}));
};

/** The place of the slice `id`, or null when status reads none here. */
export const placeOf = (root: AbsPath, id: string): TrialPlace | null =>
	placesIn(root).find(({ slice }) => slice.id === id) ?? null;

/** A trial, with its two branches. */
export type Trial = TrialPlace & {
	readonly root: AbsPath;
	readonly trial: string;
	readonly home: string;
};

/** The slices whose file names a trial's branch, approved by now or not. */
export const trialsIn = (root: AbsPath): readonly Trial[] =>
	placesIn(root).flatMap((place) => {
		const { slice, home } = place;
		const { build_branch: trial } = slice;
		return isTrialName(trial) && home !== undefined
			? [{ ...place, root, trial, home }]
			: [];
	});

export const isBranch = (root: AbsPath, branch: string): boolean =>
	runGit(root, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).ok;

/** Whether the feature's branch `home` got commits since `trial` was made on it. */
export const isOldTrial = (
	root: AbsPath,
	{ trial, home }: Pick<Trial, "trial" | "home">,
): boolean => !runGit(root, ["merge-base", "--is-ancestor", home, trial]).ok;

/** What git prints for `args`; a Stopped that says `what` failed. */
export const must = (
	root: AbsPath,
	what: string,
	args: readonly string[],
): string => {
	const run = runGit(root, args);
	if (run.ok) return run.stdout.trim();
	throw new Stopped(`${what}: ${gitProblem(run)}`);
};

/** Throws a Stopped that says `what` cannot be done while files are uncommitted. */
export const refuseUncommitted = (root: AbsPath, what: string): void => {
	const { paths } = uncommittedIn(root);
	const [first] = paths;
	if (first === undefined) return;
	const more = paths.length > 1 ? ` and ${paths.length - 1} more` : "";
	throw new Stopped(
		`${what} while ${root} has uncommitted files (${first}${more}): commit them, or move them away, then run odin run again`,
	);
};

const FRONT = /^(\uFEFF?---\r?\n)([\s\S]*?)(\r?\n---(?:\r?\n|$))/;
const FIELD = /^build_branch:[^\r\n]*/m;

/** The frontmatter `fields` with `line` in place of their `build_branch`, or after them. */
const withField = (fields: Markdown, line: string, eol: string): Markdown =>
	FIELD.test(fields)
		? fields.replace(FIELD, () => line)
		: `${fields}${eol}${line}`;

/** Writes `branch` as the `build_branch` of the slice file, which is no part of what is
    approved (append-only.mjs). */
export const writeBranch = (file: AbsPath, branch: string): void => {
	const text = readFileSync(file, "utf-8");
	const line = `build_branch: ${branch}`;
	const changed = text.replace(FRONT, (_, open, fields: string, close) => {
		const eol = close.startsWith("\r") ? "\r\n" : "\n";
		return `${open}${withField(fields, line, eol)}${close}`;
	});
	if (changed === text)
		throw new Stopped(`${file} has no frontmatter to write in`);
	replaceFile(file, changed);
};
