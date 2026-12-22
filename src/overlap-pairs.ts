// overlap-pairs.ts: the pair check of the features at work in the linked worktrees of one
// repository (`odin overlap`, overlap.ts, and `odin run --worktree`, run-overlap.ts).
// Each worktree is read once (overlap-side.ts), each pair gets its result
// (overlap-kinds.ts, with the maps of the main checkout, overlap-map.ts) and the trial
// merge of the two branch tips (overlap-merge.ts). A map that cannot be read leaves no
// pair `clear` or `shared-guides`: those become `unknown`. It writes no file.
//
// Importable: checkPairs, activePaths, pairLines, clearNote, Pair, Check.

import type { Merge, Result, Side } from "./overlap-kinds.ts";
import { pairResult } from "./overlap-kinds.ts";
import { dependencyOf, mapsAt } from "./overlap-map.ts";
import { trialMerge } from "./overlap-merge.ts";
import { isActive, readSide } from "./overlap-side.ts";
import { mainOf, pathsOf } from "./run-fleet.ts";
import type { Repo } from "./status-git.ts";
import { pickNamed, readStatus } from "./status-read.ts";

type Home = Pick<Repo, "commonDir" | "root">;

export type Pair = Result & {
	readonly worktrees: readonly [string, string];
	readonly features: readonly [string | null, string | null];
	readonly merge: Merge;
};

export type Check = {
	readonly pairs: readonly Pair[];
	readonly diagnostics: readonly string[];
};

type Read = Side & { readonly tip: string | null };

/** The linked worktrees of the repository whose branch names a feature at work. */
export const activePaths = (repo: Home, diagnostics: string[]): string[] => {
	const main = mainOf(repo);
	return pathsOf(repo)
		.filter((path) => path !== main)
		.filter((path) => {
			try {
				return isActive(readStatus(path, pickNamed));
			} catch (error) {
				diagnostics.push(`${path}: cannot be read: ${String(error)}`);
				return false;
			}
		});
};

/** `result` made `unknown` when maps that cannot be read may hide a dependency. */
const withMapProblems = (
	result: Result,
	problems: readonly string[],
): Result => {
	const [first] = problems;
	if (first === undefined) return result;
	if (result.result !== "clear" && result.result !== "shared-guides")
		return result;
	return {
		...result,
		result: "unknown",
		reason: `cannot tell whether one needs the other: ${first}`,
	};
};

/** Every pair of `paths` that `only` is in (every pair when it is null). */
const pairsOf = (
	reads: readonly Read[],
	only: string | null,
): (readonly [Read, Read])[] =>
	reads.flatMap((one, i) =>
		reads
			.slice(i + 1)
			.filter((two) => only === null || [one.path, two.path].includes(only))
			.map((two) => [one, two] as const),
	);

/** The pair check of `paths` in the repository of `repo`: every pair, or with `only`
    each pair that worktree is in. */
export const checkPairs = (
	repo: Home,
	paths: readonly string[],
	only: string | null = null,
): Check => {
	const diagnostics: string[] = [];
	const reads = paths.map((path) => readSide(path, diagnostics));
	const { maps, problems } = mapsAt(mainOf(repo) ?? repo.root);
	diagnostics.push(...problems);
	const pairs = pairsOf(reads, only).map(([one, two]): Pair => {
		const result = pairResult(one, two, dependencyOf(maps, one, two));
		return {
			...withMapProblems(result, problems),
			worktrees: [one.path, two.path],
			features: [one.feature, two.feature],
			merge: trialMerge(repo.root, one.tip, two.tip),
		};
	});
	return { pairs, diagnostics: [...new Set(diagnostics)] };
};

/** What a clear cannot see, said once per run. */
export const clearNote =
	"no shared file; two features can still break each other through a changed function; the final combined check finds that";

const mergeText = ({ status, files, why }: Merge): string => {
	if (status === "clean") return "trial merge: merges cleanly";
	if (status === "conflict")
		return `trial merge: conflicts in ${files.join(", ")}`;
	return why ?? "trial merge not available";
};

const nameOf = (pair: Pair, at: 0 | 1): string =>
	`${pair.features[at] ?? "no feature"} (${pair.worktrees[at]})`;

/** The pair, in two lines. */
export const pairLines = (pair: Pair): readonly string[] => [
	`${nameOf(pair, 0)} and ${nameOf(pair, 1)}: ${pair.result}: ${pair.reason}`,
	`  ${mergeText(pair.merge)}`,
];
