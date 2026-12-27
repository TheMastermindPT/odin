// run-target.ts: in which worktree a call of `odin run` works: the one it stands in, the
// one `--worktree <path>` names, or the one whose question `--answer-to` names
// (run-fleet.ts). `--worktree` is for a window in the main checkout, which starts one run
// per feature. From another linked worktree it is refused: what the developer is asked
// there would count as a question of that worktree and stop its own run
// (skills/_shared/asks.mjs), and an answer as that worktree's answer.
//
// Importable: targetOf, worktreeFlag, goOnCommand, GoOn.

import { resolve } from "node:path";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { mainOf, pathsOf, type QuestionId, worktreeOf } from "./run-fleet.ts";
import { Stopped } from "./run-step.ts";
import type { Repo } from "./status-git.ts";

/** `--worktree="C:/a b"`, as a command that a stop prints. */
export const worktreeFlag = (path: string): string => `--worktree="${path}"`;

/** Whether two real paths name one folder: case aside on Windows. */
export const isSame = (a: string, b: string): boolean =>
	process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** A worktree as the call gives it, and the folder of the call. */
type Given = { readonly path: string; readonly cwd: string };

/** The worktree of the repository that `given` names; throws when there is none, or
    when it is the main checkout `main`. */
const existingWorktree = (
	here: Repo,
	given: Given,
	main: string | null,
): string => {
	const wanted = realPosix(resolve(given.cwd, given.path));
	const all = pathsOf(here);
	const path = all.find((one) => isSame(one, wanted));
	if (path === undefined)
		throw new Stopped(
			`${given.path} is no worktree of this repository that is there now; nothing was started`,
			all.filter((one) => one !== main).map((one) => `worktree: ${one}`),
		);
	if (path === main)
		throw new Stopped(
			`${given.path} is the main checkout: --worktree takes the linked worktree of a feature`,
		);
	return path;
};

/** Whether a call from `root` may run the worktree at `path`: from that worktree, or
    from the main checkout `main` (any, when the repository has none). */
const mayRunFrom = (root: string, path: string, main: string | null): boolean =>
	isSame(path, root) || main === null || isSame(main, root);

/** How a run goes on. */
export type GoOn = {
	/** The command alone. */
	readonly command: string;
	/** The folder to give it from, when that is another one than the caller's; else null. */
	readonly place: string | null;
	/** The same in a sentence, with the place to give it from when that is another one. */
	readonly words: string;
};

/** How the run in the worktree at `path` goes on, for a caller in `from` that named its
    feature as `named` (`--feature <slug>`), if at all. Where `--worktree` is refused, the
    words say from where to give it. */
export const goOnCommand = (
	path: string,
	from: Pick<Repo, "root">,
	named: readonly string[] = [],
): GoOn => {
	const root = realPosix(from.root);
	const flag = isSame(path, root) ? [] : [worktreeFlag(path)];
	const command = ["odin run", ...flag, ...named].join(" ");
	const main = mainOf(from);
	const place = mayRunFrom(root, path, main) ? null : main;
	const from_ = place === null ? "" : ` from the main checkout ${place}`;
	return { command, place, words: `${command}${from_}` };
};

/** The linked worktree that `given` names, for a call from `here`. */
const namedWorktree = (here: Repo, given: Given): string => {
	const main = mainOf(here);
	const path = existingWorktree(here, given, main);
	if (mayRunFrom(realPosix(here.root), path, main)) return path;
	throw new Stopped(
		`this is another worktree, where a question about ${path} would count as its own: start it from the main checkout, ${main}, with odin run ${worktreeFlag(path)}`,
	);
};

type Wanted = {
	readonly to: QuestionId | null;
	readonly worktree: Given | null;
};

/** The top folder of the worktree where a call from `here` works. */
export const targetOf = (here: Repo, { to, worktree }: Wanted): string => {
	if (to !== null) return worktreeOf(here, to);
	return worktree === null
		? realPosix(here.root)
		: namedWorktree(here, worktree);
};
