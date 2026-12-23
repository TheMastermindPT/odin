// run-uncommitted.ts: which uncommitted files in a worktree are the own work of `odin run`
// (run.ts), and which it has no record of leaving, such as a slice half built by hand in an
// ordinary Claude window. The rule:
//   1. A file that `odin run` cannot account for when a turn starts stays strange, whatever
//      the session does, until a commit takes it or the developer allows it.
//   2. What appears while a turn runs is the run's own, until a commit takes it.
//   3. Before every new session, a strange file is a question to the developer, and the
//      answer allows exactly the files it was asked about (run-decision.ts).
// So every turn is logged with both lists when it starts and when it ends (run-log.ts
// `left`), and a run that is cut off loses neither.
//   counted      changed, staged, deleted and untracked files. Untracked ones too: most of
//                a slice built by hand is new files that nobody staged yet;
//   not counted  ignored files, and everything under `.odin/`, which are Odin's records.
// What git cannot say is a Stopped, never "clean".
//
// The limits: a file that another window writes while a session works cannot be told from
// the session's own, so it counts as the run's; so does one written after a session ended
// that no `odin run` was following, until the next run sees that end; files go by
// their path, so an edit by hand of a file that the run left uncommitted is not noticed;
// and a commit that a turn took over by a fast-forward counts as made in it, while one
// that a merge brought does not.
//
// Importable: headOf, uncommittedIn, atStart, atEnd, leftIn, Left.

import { gitProblem, nulFields } from "./git.ts";
import type { AbsPath } from "./packet-types.ts";
import { Stopped } from "./run-step.ts";
import { readGit } from "./status-git.ts";

/** Uncommitted files, and the commit they stand on. */
type Uncommitted = {
	/** Null when git cannot say, such as before the first commit. */
	readonly head: string | null;
	/** From the worktree's top folder, sorted. */
	readonly paths: readonly string[];
};

/** The uncommitted files at the start or the end of a turn, told apart. */
export type Left = {
	readonly head: string | null;
	readonly own: readonly string[];
	readonly strange: readonly string[];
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

/** The files in `left` that are the run's own still at the commit `head`. When git cannot
    say what was committed since, none is. */
const stillOwn = (
	root: AbsPath,
	left: Left | null,
	head: string | null,
): readonly string[] => {
	if (left === null || left.own.length === 0) return [];
	const committed = committedSince(root, left.head, head);
	if (committed === null) return [];
	const taken = new Set(committed);
	return left.own.filter((path) => !taken.has(path));
};

const split = (
	{ head, paths }: Uncommitted,
	isOwn: (path: string) => boolean,
): Left => ({
	head,
	own: paths.filter(isOwn),
	strange: paths.filter((path) => !isOwn(path)),
});

/** The uncommitted files at `root` before a turn, `left` being what the last one there
    left, and `allowed` the files that the developer let this one go over. */
export const atStart = (
	root: AbsPath,
	left: Left | null,
	allowed: readonly string[] = [],
): Left => {
	const now = uncommittedIn(root);
	const own = new Set([...stillOwn(root, left, now.head), ...allowed]);
	return split(now, (path) => own.has(path));
};

/** The files in the commits made on the branch from `from` to `to`, without what a merge
    brought; none when git cannot say. */
const committedBetween = (
	root: AbsPath,
	from: string | null,
	to: string | null,
): readonly string[] => {
	if (from === null || to === null) return [];
	const only = ["--first-parent", "--no-merges", "--no-show-signature"];
	const names = ["--format=", "--name-only", "--no-renames", "-z"];
	const args = ["log", ...only, ...names, `${from}..${to}`, "--"];
	const run = readGit(root, args);
	return run.ok ? nulFields(run.stdout) : [];
};

/** The same at the end of the turn that started with `start`: a strange file that a
    commit of the turn took is strange no more. */
export const atEnd = (root: AbsPath, start: Left): Left => {
	const now = uncommittedIn(root);
	const strange = new Set(start.strange);
	if (strange.size > 0) {
		// An amended or rebased commit lists its old files again: what was taken differs too.
		const differs = new Set(committedSince(root, start.head, now.head));
		for (const path of committedBetween(root, start.head, now.head))
			if (differs.has(path)) strange.delete(path);
	}
	return split(now, (path) => !strange.has(path));
};

/** What a line of the run log says in `left`, or null when it does not say. */
export const leftIn = (value: unknown): Left | null => {
	const { head, own, strange } = Object(value);
	if (!Array.isArray(own) || !Array.isArray(strange)) return null;
	return { head: typeof head === "string" ? head : null, own, strange };
};
