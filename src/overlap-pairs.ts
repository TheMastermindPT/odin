// overlap-pairs.ts: the pair check of the features at work in the linked worktrees of one
// repository (`odin overlap`, overlap.ts, and `odin run --worktree`, run-overlap.ts).
// Each worktree is read once (readerOf, overlap-side.ts), each pair gets its result
// (overlap-kinds.ts, with the maps of the main checkout, overlap-map.ts) and the trial
// merge of the two branch tips (overlap-merge.ts). A map that cannot be read leaves no
// pair `clear` or `shared-guides`: those become `unknown`. It writes no file.
//
// Importable: checkPairs, activePaths, readerOf, pairLines, clearNote, Pair, Check, Reader.

import type { Merge, Result } from "./overlap-kinds.ts";
import { pairResult } from "./overlap-kinds.ts";
import { dependencyOf, mapNotes, mapsAt } from "./overlap-map.ts";
import { trialMerge } from "./overlap-merge.ts";
import { isActive, readSide, type SideRead } from "./overlap-side.ts";
import { mainOf, pathsOf } from "./run-fleet.ts";
import type { Repo } from "./status-git.ts";
import { pickNamed, readStatus, type StatusRead } from "./status-read.ts";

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

/** What status reads in a worktree, read once per path; throws when it cannot. */
export type Reader = (path: string) => StatusRead;

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** A Reader that reads each worktree once, and keeps why one cannot be read. */
export const readerOf = (): Reader => {
	const kept = new Map<string, StatusRead | Error>();
	return (path) => {
		if (!kept.has(path))
			try {
				kept.set(path, readStatus(path, pickNamed));
			} catch (error) {
				kept.set(path, new Error(messageOf(error)));
			}
		const read = kept.get(path);
		if (read instanceof Error || read === undefined) throw read;
		return read;
	};
};

/** The linked worktrees of the repository whose branch names a feature at work. */
export const activePaths = (
	repo: Home,
	diagnostics: string[],
	read: Reader,
): string[] => {
	const main = mainOf(repo);
	return pathsOf(repo)
		.filter((path) => path !== main)
		.filter((path) => {
			try {
				return isActive(read(path));
			} catch (error) {
				diagnostics.push(`${path}: cannot be read: ${messageOf(error)}`);
				return false;
			}
		});
};

/** The worktree at `path` for the pair check; one that cannot be read is a problem. */
const sideAt = (
	path: string,
	read: Reader,
	diagnostics: string[],
): SideRead => {
	try {
		return readSide(path, read(path), diagnostics);
	} catch (error) {
		const problem = `cannot be read: ${messageOf(error)}`;
		const none = { branch: null, tip: null, feature: null, designed: false };
		return { ...none, path, files: [], problem };
	}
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
	reads: readonly SideRead[],
	only: string | null,
): (readonly [SideRead, SideRead])[] =>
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
	{
		only = null,
		read = readerOf(),
	}: { only?: string | null; read?: Reader } = {},
): Check => {
	const diagnostics: string[] = [];
	const reads = paths.map((path) => sideAt(path, read, diagnostics));
	const { maps, problems, notes } = mapsAt(mainOf(repo) ?? repo.root);
	diagnostics.push(...problems, ...notes);
	const pairs = pairsOf(reads, only).map(([one, two]): Pair => {
		const result = pairResult(one, two, {
			dependency: dependencyOf(maps, one, two),
			notes: mapNotes(maps, [one, two]),
		});
		return {
			...withMapProblems(result, problems),
			worktrees: [one.path, two.path],
			features: [one.feature, two.feature],
			merge: trialMerge(repo.root, one.tip, two.tip),
		};
	});
	return { pairs, diagnostics: [...new Set(diagnostics)] };
};

/** Whether the pair is a question for the developer, or refused: one needs the other,
    both change a source file, or the trial merge conflicts. */
export const isFlagged = (pair: Pair): boolean =>
	pair.result === "depends" ||
	pair.result === "shared-source" ||
	pair.merge.status === "conflict";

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

const RESULT_WORDS: { readonly [kind: string]: string } = {
	depends: "depends, refused",
};

/** The first line of the pair. */
export const pairHead = (pair: Pair): string =>
	`${nameOf(pair, 0)} and ${nameOf(pair, 1)}: ${RESULT_WORDS[pair.result] ?? pair.result}: ${pair.reason}`;

/** The pair, its trial merge and its notes, one line each. */
export const pairLines = (pair: Pair): readonly string[] => [
	pairHead(pair),
	`  ${mergeText(pair.merge)}`,
	...pair.notes.map((note) => `  note: ${note}`),
];
