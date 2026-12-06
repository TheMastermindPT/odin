// packet-impact.ts — the minimum known impact of a slice's touched files, from git alone
// (no analysis tool is spawned): co-change neighbours from the last COCHANGE_COMMITS
// commits, skipping any commit that touched more than WIDE_COMMIT files (a sweep says
// nothing about coupling), and companion tests (test files whose stem is a touched
// source file's). Small on purpose: deep-review's review-range.mjs and
// architectural-review's metrics.mjs compute richer versions as whole-run CLIs with no
// importable pure function, so this module keeps its own few lines.

import { isTest } from "../skills/_shared/source-vocab.mjs";
import { gitProblem, nulFields, runGit } from "./git.ts";
import type { AbsPath, RepoPath, Rev } from "./packet-types.ts";

const COCHANGE_COMMITS = 200;
const WIDE_COMMIT = 25;
const THIN_HISTORY = 30;
const MIN_SUPPORT = 2;
const MAX_NEIGHBOURS = 10;
const MAX_COMPANIONS = 15;

type Neighbour = {
	readonly path: string;
	readonly partner: string;
	readonly support: number;
	/** Percent of the partner's commits that also changed `path`. */
	readonly confidence: number;
};

export type CoChange =
	| { readonly available: false; readonly why: string }
	| {
			readonly available: true;
			readonly read: number;
			readonly used: number;
			readonly neighbours: readonly Neighbour[];
	  };

/** The file lists of the last commits reachable from `rev`, or why they cannot be read. */
const commitFiles = (root: AbsPath, rev: Rev): string[][] | string => {
	const run = runGit(root, [
		"log",
		"-n",
		String(COCHANGE_COMMITS),
		"--no-renames",
		"--format=%x1e",
		"--name-only",
		rev,
	]);
	if (!run.ok) return `git log failed: ${gitProblem(run)}`;
	return run.stdout
		.split("\x1e")
		.slice(1)
		.map((chunk) => chunk.split("\n").filter((line) => line !== ""));
};

const countOf = (map: Map<string, number>, key: string) => map.get(key) ?? 0;

/** Each touched file's commit count and each (touched, other) pair's shared count. */
const tally = (commits: readonly string[][], touched: ReadonlySet<string>) => {
	const own = new Map<string, number>();
	const pairs = new Map<string, number>();
	for (const files of commits) {
		const mine = files.filter((f) => touched.has(f));
		const others = files.filter(
			(f) => !touched.has(f) && !f.startsWith(".odin/"),
		);
		for (const t of mine) {
			own.set(t, countOf(own, t) + 1);
			for (const o of others) {
				const key = `${t}\0${o}`;
				pairs.set(key, countOf(pairs, key) + 1);
			}
		}
	}
	return { own, pairs };
};

const byStrength = (a: Neighbour, b: Neighbour) =>
	b.support - a.support ||
	b.confidence - a.confidence ||
	a.path.localeCompare(b.path) ||
	a.partner.localeCompare(b.partner);

/** The strongest co-change neighbours of `touched` in the history before `rev`. */
export const coChange = (
	root: AbsPath,
	rev: Rev | null,
	touched: readonly string[],
): CoChange => {
	if (rev === null)
		return { available: false, why: "no commit to read history from" };
	const commits = commitFiles(root, rev);
	if (typeof commits === "string") return { available: false, why: commits };
	const used = commits.filter((files) => files.length <= WIDE_COMMIT);
	const { own, pairs } = tally(used, new Set(touched));
	const all = [...pairs].flatMap(([key, support]): Neighbour[] => {
		const [partner = "", path = ""] = key.split("\0");
		if (support < MIN_SUPPORT) return [];
		const confidence = Math.round((100 * support) / countOf(own, partner));
		return [{ path, partner, support, confidence }];
	});
	const seen = new Set<string>();
	const neighbours = all.sort(byStrength).filter((n) => {
		if (seen.has(n.path)) return false;
		seen.add(n.path);
		return true;
	});
	return {
		available: true,
		read: commits.length,
		used: used.length,
		neighbours: neighbours.slice(0, MAX_NEIGHBOURS),
	};
};

/** Why a co-change result is thin, or null when it is not. */
export const thinHistory = (result: CoChange): string | null => {
	if (!result.available) return null;
	if (result.used < THIN_HISTORY)
		return `thin history: ${result.used} commit(s) of at most ${WIDE_COMMIT} files in the last ${result.read} read`;
	return null;
};

const base = (path: RepoPath) => path.slice(path.lastIndexOf("/") + 1);
const withoutExt = (name: string) => {
	const dot = name.lastIndexOf(".");
	return dot <= 0 ? name : name.slice(0, dot);
};

/** The stem a test file tests: `a.test.ts`, `test_a.py`, `a_test.go`, `ATest.java` -> `a`. */
const testStem = (path: RepoPath): string =>
	withoutExt(base(path))
		.replace(/\.(?:test|spec)$/i, "")
		.replace(/^test_/i, "")
		.replace(/_(?:test|tests|spec)$/i, "")
		.replace(/Tests?$/, "")
		.toLowerCase();

const GENERIC_STEMS = new Set([
	"index",
	"main",
	"mod",
	"__init__",
	"utils",
	"util",
]);

/** The tracked files at `rev`, or the index's when `rev` is null; throws when git fails. */
export const trackedFiles = (root: AbsPath, rev: Rev | null): RepoPath[] => {
	const args =
		rev === null
			? ["ls-files", "-z"]
			: ["ls-tree", "-r", "-z", "--name-only", rev];
	const run = runGit(root, args);
	if (!run.ok) throw new Error(`git ${args[0]} failed: ${gitProblem(run)}`);
	return nulFields(run.stdout);
};

/** Test files whose stem matches a touched source file's, at most MAX_COMPANIONS. */
export const companionTests = (
	tracked: readonly string[],
	touched: readonly string[],
): { readonly tests: readonly string[]; readonly more: number } => {
	const stems = new Set(
		touched
			.filter((p) => !isTest(p))
			.map((p) => withoutExt(base(p)).toLowerCase())
			.filter((stem) => !GENERIC_STEMS.has(stem)),
	);
	const tests = [...new Set([...tracked, ...touched])]
		.filter((p) => isTest(p) && stems.has(testStem(p)))
		.sort();
	return {
		tests: tests.slice(0, MAX_COMPANIONS),
		more: Math.max(0, tests.length - MAX_COMPANIONS),
	};
};
