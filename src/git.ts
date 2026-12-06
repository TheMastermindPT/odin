// git.ts — the few git calls the odin commands make, run with `core.quotepath=off` so a
// path git prints is the path as written. runGit never throws; gitProblem names
// why a call failed.

import { spawnSync } from "node:child_process";

export type GitRun = {
	readonly ok: boolean;
	readonly status: number | null;
	readonly stdout: string;
	readonly stderr: string;
};

const MAX_BUFFER = 64 * 1024 * 1024;

/** `git ...args` in `cwd`, `input` on its stdin when given, `env` laid over this
    process's environment when given; never throws. */
export const runGit = (
	cwd: string,
	args: readonly string[],
	input?: string,
	env?: Readonly<Record<string, string>>,
): GitRun => {
	const res = spawnSync("git", ["-c", "core.quotepath=off", ...args], {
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

/** The first line of git's stderr, or the exit status when it printed nothing. */
export const gitProblem = (run: GitRun): string =>
	run.stderr.split("\n")[0] || `exit ${String(run.status)}`;

/** The git top level of `cwd`; throws outside a repository. */
export const gitTop = (cwd: string): string => {
	const run = runGit(cwd, ["rev-parse", "--show-toplevel"]);
	if (!run.ok) throw new Error(`not a git repository: ${gitProblem(run)}`);
	return run.stdout.trim();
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
