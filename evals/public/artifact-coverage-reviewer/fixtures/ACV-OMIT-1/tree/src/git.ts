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

/** `git ...args` in `cwd`; never throws. */
export const runGit = (cwd: string, args: readonly string[]): GitRun => {
	const res = spawnSync("git", ["-c", "core.quotepath=off", ...args], {
		cwd,
		encoding: "utf-8",
		maxBuffer: MAX_BUFFER,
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

/** The NUL-separated fields of `-z` output, without the empty tail. */
export const nulFields = (text: string): string[] =>
	text.split("\0").filter((field) => field !== "");
