// evidence-range.ts — the one range `odin evidence` reads: `mergeBase..head`, with
// `mergeBase = git merge-base base head` resolved once, so commits the target gained
// after the branch left it are never scanned or counted. Outside git, an unknown
// revision, unrelated histories and a head with nothing beyond the merge-base are
// broken calls (they throw).

import { renamedRangeFiles } from "../skills/_shared/lane.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import { UsageError } from "./contract.ts";
import { gitProblem, runGit } from "./git.ts";

type ChangedFile = {
	readonly path: string;
	readonly added?: number;
	readonly deleted?: number;
};

export type Range = {
	readonly root: string;
	readonly base: string;
	readonly head: string;
	readonly mergeBase: string;
	/** The checked-out branch (or the CI's PR branch), or null when detached. */
	readonly branch: string | null;
	readonly files: readonly ChangedFile[];
};

/** The repository a call runs in: its real top folder. */
type Repo = { readonly root: string };

const topOf = (cwd: string): Repo => {
	const run = runGit(cwd, ["rev-parse", "--show-toplevel"]);
	if (!run.ok) throw new Error(`not a git repository: ${gitProblem(run)}`);
	return { root: realPosix(run.stdout.trim()) };
};

/** The full SHA `rev` names in `repo`, or null. */
const verifiedSha = ({ root }: Repo, rev: string): string | null => {
	const run = runGit(root, ["rev-parse", "--verify", "-q", `${rev}^{commit}`]);
	return run.ok ? run.stdout.trim() : null;
};

/** The two revisions a call names, as given or as full SHAs. */
export type Ends = { readonly base: string; readonly head: string };

/** What an error calls the two ends, and what the caller does with the range. */
type Wording = Ends & { readonly purpose: string };
const EVIDENCE: Wording = {
	base: "--base",
	head: "--head",
	purpose: "evidence",
};

/** Both ends as full SHAs; throws when either names no commit. */
const commitShas = (repo: Repo, given: Ends, says: Wording): Ends => {
	const sha = (flag: keyof Ends) => {
		const found = verifiedSha(repo, given[flag]);
		if (found === null)
			throw new Error(`${says[flag]} ${given[flag]} does not name a commit`);
		return found;
	};
	return { base: sha("base"), head: sha("head") };
};

const mergeBaseOf = (
	{ root }: Repo,
	{ base, head }: Ends,
	says: Wording,
): string => {
	const run = runGit(root, ["merge-base", base, head]);
	if (run.status === 1)
		throw new Error(
			`${says.base} and ${says.head} share no history (no merge-base)`,
		);
	if (!run.ok) throw new Error(`git merge-base failed: ${gitProblem(run)}`);
	const mergeBase = run.stdout.trim();
	if (mergeBase === head)
		throw new Error(
			`${says.head} has no commits beyond its merge-base with ${says.base}: nothing to ${says.purpose}`,
		);
	return mergeBase;
};

/** The checked-out branch, else (a detached CI checkout) GITHUB_HEAD_REF, else null. */
const branchOf = ({ root }: Repo): string | null => {
	const run = runGit(root, ["symbolic-ref", "--short", "-q", "HEAD"]);
	if (run.ok && run.stdout.trim() !== "") return run.stdout.trim();
	return process.env.GITHUB_HEAD_REF || null;
};

/** The resolved endpoints and merge-base of a range, without its diff or branch. */
type RangeEnds = {
	readonly root: string;
	readonly base: string;
	readonly head: string;
	readonly mergeBase: string;
};

/** The endpoints and merge-base of `given` in the repository at `cwd`; an error calls
    them what `says` does. */
export const resolveRangeEnds = (
	cwd: string,
	given: Ends,
	says: Wording = EVIDENCE,
): RangeEnds => {
	const repo = topOf(cwd);
	const ends = commitShas(repo, given, says);
	const mergeBase = mergeBaseOf(repo, ends, says);
	return { root: repo.root, ...ends, mergeBase };
};

/** The range of `odin evidence --base <base> --head <head>` run in `cwd`. */
export const resolveRange = (cwd: string, given: Ends): Range => {
	const ends = resolveRangeEnds(cwd, given);
	return {
		...ends,
		branch: branchOf({ root: ends.root }),
		files: renamedRangeFiles(ends.root, `${ends.mergeBase}..${ends.head}`),
	};
};

const required = (value: string | undefined, name: keyof Ends): string => {
	if (value === undefined) throw new UsageError(`--${name} is required`);
	return value;
};

const parseEndsCall = (args: readonly string[]): Ends => {
	const { values, positionals } = parseCall(args, {
		base: { type: "string" },
		head: { type: "string" },
	});
	requirePositionals(positionals, 0, "nothing");
	return {
		base: required(values.base, "base"),
		head: required(values.head, "head"),
	};
};

/** The range of a `--base <rev> --head <rev>` call with nothing else, run in `cwd`. */
export const rangeOfCall = (args: readonly string[], cwd: string): Range =>
	resolveRange(cwd, parseEndsCall(args));

/** The resolved endpoints and merge-base of a `--base <rev> --head <rev>` call with
    nothing else, run in `cwd`, without reading the diff or branch. */
export const rangeEndsOfCall = (
	args: readonly string[],
	cwd: string,
): RangeEnds => resolveRangeEnds(cwd, parseEndsCall(args));

/** True when `sha` is a commit of `mergeBase..head` (head itself included). */
export const inRange = (range: Range, sha: string): boolean => {
	const ancestorOf = (end: "head" | "mergeBase") =>
		runGit(range.root, ["merge-base", "--is-ancestor", sha, range[end]]).ok;
	return ancestorOf("head") && !ancestorOf("mergeBase");
};

/** The full SHA `rev` names in the range's repository, or null. */
export const shaOf = (range: Range, rev: string): string | null =>
	verifiedSha(range, rev);
