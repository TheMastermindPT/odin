// git.ts — the few git calls the odin commands make, run with `core.quotepath=off` so a
// path git prints is the path as written. runGit never throws; gitProblem names
// why a call failed.

import { spawnSync } from "node:child_process";
import { askOnce } from "../skills/_shared/git-once.mjs";

export type GitRun = {
	readonly ok: boolean;
	readonly status: number | null;
	readonly stdout: string;
	readonly stderr: string;
};

const MAX_BUFFER = 64 * 1024 * 1024;

/** `git ...args` in `cwd`, `input` on its stdin when given, `env` laid over this
    process's environment when given; never throws. With neither, a question is asked once
    inside askingOnce (git-once.mjs). */
export const runGit = (
	cwd: string,
	args: readonly string[],
	input?: string,
	env?: Readonly<Record<string, string>>,
): GitRun => {
	const all = ["-c", "core.quotepath=off", ...args];
	const ask = (): GitRun => {
		const res = spawnSync("git", all, {
			cwd,
			encoding: "utf-8",
			maxBuffer: MAX_BUFFER,
			...(input === undefined ? {} : { input }),
			...(env === undefined ? {} : { env: { ...process.env, ...env } }),
		});
		return {
			ok: res.status === 0,
			status: res.status,
			stdout: res.stdout ?? "",
			stderr: (res.stderr ?? res.error?.message ?? "").trim(),
		};
	};
	return input === undefined && env === undefined
		? askOnce(cwd, all, ask)
		: ask();
};

/** The first line of git's stderr, or the exit status when it printed nothing. */
export const gitProblem = (run: GitRun): string =>
	run.stderr.split("\n")[0] || `exit ${String(run.status)}`;

/** `git rev-parse --show-toplevel` in `cwd`, in English so noRepoFix can read it. */
export const topRun = (cwd: string): GitRun =>
	runGit(
		cwd,
		["--no-optional-locks", "rev-parse", "--show-toplevel"],
		undefined,
		{ LC_ALL: "C" },
	);

/** What to do when topRun failed because no repository is around the folder; null for
    any other failure (a broken worktree link, a folder of another owner), which `git
    init` would not fix. */
export const noRepoFix = (run: GitRun): string | null =>
	/not a git repository \(or any/.test(run.stderr)
		? "run `git init` in this folder, or go to your project folder"
		: null;

/** The git top level of `cwd`; else throws what to do, or `what` with git's reason. */
export const gitTop = (cwd: string, what = "not a git repository"): string => {
	const run = topRun(cwd);
	if (run.ok) return run.stdout.trim();
	const fix = noRepoFix(run);
	throw new Error(
		fix === null
			? `${what}: ${gitProblem(run)}`
			: `this folder is not a git repository: ${fix}`,
	);
};

/** The NUL-separated fields of `-z` output, without the empty tail. */
export const nulFields = (text: string): string[] =>
	text.split("\0").filter((field) => field !== "");

/** The repository's files from its root: tracked and untracked-not-ignored, without
    the tracked ones deleted from disk. Throws when git cannot list them. */
export const listFiles = (root: string): string[] => {
	const list = (args: readonly string[]) => {
		const run = runGit(root, ["ls-files", "-z", ...args]);
		if (!run.ok)
			throw new Error(`cannot list the repository's files: ${gitProblem(run)}`);
		return nulFields(run.stdout);
	};
	const deleted = new Set(list(["--deleted"]));
	return list(["--cached", "--others", "--exclude-standard"]).filter(
		(path) => !deleted.has(path),
	);
};
