// status-git.ts — the git facts `odin status` shows: the repository's top folder, its
// worktree git dir and common dir, the branch (`(detached)` for a detached HEAD), HEAD's
// short sha and subject (`unavailable: no commit yet` on an unborn branch) and how many
// files are changed and untracked. Every call is a read: each runs with
// `--no-optional-locks` (readGit), so `status` never refreshes the index. A cwd in no
// repository, or a git that refuses a question, is a broken call (it throws).

import { DETACHED, readHeadBranch } from "../skills/_shared/cycles.mjs";
import { realPath } from "../skills/_shared/real-path.mjs";
import { type GitRun, gitProblem, runGit } from "./git.ts";
import { type Unavailable, unavailable } from "./stats-log.ts";

type Head =
	| { readonly status: "ok"; readonly sha: string; readonly subject: string }
	| Unavailable;

export type GitFacts = {
	readonly branch: string;
	readonly head: Head;
	readonly changed: number;
	readonly untracked: number;
};

export type Repo = {
	/** The real top folder of the worktree. */
	readonly root: string;
	/** The worktree's own git dir (a pending handoff lives there). */
	readonly gitDir: string;
	/** The git dir every worktree shares (the cycle log and issue drafts live there). */
	readonly commonDir: string;
	readonly facts: GitFacts;
};

/** `git --no-optional-locks ...args` in `cwd`: a read that never refreshes the index
    or takes any other optional lock. Never throws. */
export const readGit = (cwd: string, args: readonly string[]): GitRun =>
	runGit(cwd, ["--no-optional-locks", ...args]);

/** `git ...args` in `cwd`, which must succeed; else throws `what` with git's reason. */
const ask = (cwd: string, args: readonly string[], what: string): GitRun => {
	const run = readGit(cwd, args);
	if (!run.ok) throw new Error(`${what}: ${gitProblem(run)}`);
	return run;
};

const branchOf = (cwd: string): string => {
	const run = readGit(cwd, ["symbolic-ref", "--quiet", "HEAD"]);
	const head = readHeadBranch({
		status: run.status,
		out: run.stdout.trim(),
		err: run.stderr,
	});
	if ("problem" in head) throw new Error(head.problem);
	return head.branch ?? DETACHED;
};

const headOf = (cwd: string): Head => {
	const verify = readGit(cwd, ["rev-parse", "--verify", "--quiet", "HEAD"]);
	if (verify.status === 1) return unavailable("no commit yet");
	const run = ask(cwd, ["log", "-1", "--format=%h%x00%s"], "cannot read HEAD");
	const [sha = "", subject = ""] = run.stdout.trimEnd().split("\0");
	return { status: "ok", sha, subject };
};

/** Changed and untracked files, from porcelain v1 (one line per entry, a rename too). */
const worktreeOf = (cwd: string) => {
	const run = ask(
		cwd,
		["status", "--porcelain=v1", "--untracked-files=all"],
		"cannot read the worktree status",
	);
	const entries = run.stdout.split("\n").filter((line) => line !== "");
	const untracked = entries.filter((line) => line.startsWith("??")).length;
	return { changed: entries.length - untracked, untracked };
};

/** The repository `cwd` is in, with its git facts; throws outside one. */
export const readRepo = (cwd: string): Repo => {
	const top = ask(
		cwd,
		["rev-parse", "--show-toplevel"],
		"cannot find the repository's top folder",
	);
	const dirs = ask(
		cwd,
		["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir"],
		"cannot find the repository's git folders",
	);
	const [gitDir = "", commonDir = ""] = dirs.stdout.trim().split("\n");
	const root = realPath(top.stdout.trim());
	return {
		root,
		gitDir: gitDir.trim(),
		commonDir: commonDir.trim(),
		facts: { branch: branchOf(root), head: headOf(root), ...worktreeOf(root) },
	};
};
