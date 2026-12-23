// run-uncommitted.ts: the uncommitted work in a worktree that no session of `odin run`
// (run.ts) accounts for, such as a slice half built by hand in an ordinary Claude window.
// `odin run` has no record of that window, so it asks before it starts a new session over
// that work (run-decision.ts). Every turn is logged with the files that were uncommitted
// when it started and when it ended (run-log.ts `left`); those are the run's own, and so
// are the ones the developer let it go over. A file is no longer its own once a commit
// since then took it.
//   counted      changed, staged, deleted and untracked files. Untracked ones too: most of
//                a slice built by hand is new files that nobody staged yet;
//   not counted  ignored files, and everything under `.odin/`, which are Odin's records.
// Files go by their path: saving one again changes nothing here, another file does. What
// git cannot say is a Stopped, never "clean".
//
// Importable: headOf, uncommittedIn, strangeIn, leftIn, Uncommitted.

import { gitProblem, nulFields } from "./git.ts";
import type { AbsPath } from "./packet-types.ts";
import { Stopped } from "./run-step.ts";
import { readGit } from "./status-git.ts";

/** Uncommitted files, and the commit they stand on. */
export type Uncommitted = {
	/** Null when git cannot say, such as before the first commit. */
	readonly head: string | null;
	/** From the worktree's top folder, sorted. */
	readonly paths: readonly string[];
};

/** The commit checked out at `root`; null when git cannot say. */
export const headOf = (root: AbsPath): string | null => {
	const { ok, stdout } = readGit(root, ["rev-parse", "HEAD"]);
	return ok ? stdout.trim() : null;
};

const STATUS = [
	"status",
	"--porcelain=v1",
	"-z",
	"--no-renames",
	"--untracked-files=all",
	"--",
	".",
	":(exclude).odin",
];

/** The uncommitted files in the worktree at `root`. A renamed one is two: its old path
    and its new one. */
export const uncommittedIn = (root: AbsPath): Uncommitted => {
	const run = readGit(root, STATUS);
	if (!run.ok)
		throw new Stopped(
			`cannot tell whether uncommitted work is in ${root}: ${gitProblem(run)}`,
		);
	const paths = nulFields(run.stdout).map((entry) => entry.slice(3));
	return { head: headOf(root), paths: paths.toSorted() };
};

/** The files that a commit between `from` and `to` changed; null when git cannot say. */
const committedSince = (
	root: AbsPath,
	from: string | null,
	to: string | null,
): readonly string[] | null => {
	if (from === to) return [];
	if (from === null || to === null) return null;
	const args = ["diff", "--name-only", "--no-renames", "-z", from, to, "--"];
	const run = readGit(root, args);
	return run.ok ? nulFields(run.stdout) : null;
};

/** The uncommitted files at `root` that are not among those in `left`, what the last turn
    there left. When git cannot say what was committed since, none is the run's own. */
export const strangeIn = (
	root: AbsPath,
	left: Uncommitted | null,
): Uncommitted => {
	const { head, paths } = uncommittedIn(root);
	if (left === null || paths.length === 0) return { head, paths };
	const committed = committedSince(root, left.head, head);
	if (committed === null) return { head, paths };
	const taken = new Set(committed);
	const own = new Set(left.paths.filter((path) => !taken.has(path)));
	return { head, paths: paths.filter((path) => !own.has(path)) };
};

/** What a line of the run log says in `left`, or null when it does not say. */
export const leftIn = (value: unknown): Uncommitted | null => {
	const { head, paths } = Object(value);
	if (!Array.isArray(paths)) return null;
	return { head: typeof head === "string" ? head : null, paths };
};
