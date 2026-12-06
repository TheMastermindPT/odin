// tests/helpers/status-trace.mjs — the "writes nothing" checks of `odin status`: every
// file and folder under a root (sizes and mtimes, `.git` included), git's view read
// without optional locks, and the git commands one `bin/odin` run started (GIT_TRACE).

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { git } from "./git-fixtures.mjs";
import { runOdin } from "./odin.ts";

/** Every file and folder under `root` (`.git` included): size and mtime. */
export const tree = (root) => {
	const out = {};
	const walk = (dir) => {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = join(dir, entry.name);
			const { size, mtimeMs } = statSync(path);
			out[path] = `${entry.isDirectory() ? "dir" : size}@${mtimeMs}`;
			if (entry.isDirectory()) walk(path);
		}
	};
	walk(root);
	return out;
};

/** git's view of `dir`, read without taking optional locks. */
export const gitState = (dir) =>
	[
		"status --porcelain=v1 -uall",
		"stash list",
		"show-ref",
		"worktree list --porcelain",
	].map((cmd) => git(dir, "--no-optional-locks", ...cmd.split(" ")));

const TRACED = /trace: (?:built-in|exec|run_command): git (.*)$/;

/** The git commands (without `git`) that `odin ...args` run in `cwd` started, traced
    into a file under `traceDir`. The run itself must exit 0. */
export const gitTraceCommands = (args, cwd, traceDir) => {
	const file = join(traceDir, `trace-${args.join("_")}.txt`);
	const run = runOdin(args, cwd, { ...process.env, GIT_TRACE: file });
	if (run.status !== 0)
		throw new Error(`odin ${args.join(" ")} exit ${run.status}: ${run.stdout}`);
	if (!existsSync(file)) return [];
	return readFileSync(file, "utf-8")
		.split(/\r?\n/)
		.flatMap((line) => {
			const m = TRACED.exec(line);
			return m?.[1] ? [m[1].trim()] : [];
		});
};
