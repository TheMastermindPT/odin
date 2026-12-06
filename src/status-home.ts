// status-home.ts — where `odin status` reads `.odin/` from (W3c S3). Home is the
// worktree's own top folder when `<root>/.odin/artifacts` is there: looked at with
// lstat, so a link to a missing folder is there too (and read as broken by
// status-artifacts.ts, never as absent). Otherwise, in a linked worktree (its own git
// dir is not the common one), `.odin/` is usually gitignored and lives only in the main
// checkout: home is the main worktree `git worktree list` names first, unless that is a
// bare repository. A list git refuses keeps home at the worktree, with a diagnostic.
// The feature is still picked by the worktree's branch, and the session state is still
// the worktree's own (status-activity.ts).

import { lstatSync } from "node:fs";
import { join } from "node:path";
import { realPath } from "../skills/_shared/real-path.mjs";
import { listWorktrees } from "../skills/_shared/worktrees.mjs";
import type { AbsPath } from "./packet-types.ts";
import type { Repo } from "./status-git.ts";

export type Home = {
	/** The folder `.odin/` is read under. */
	readonly root: AbsPath;
	readonly diagnostics: readonly string[];
};

const isThere = (path: string): boolean =>
	lstatSync(path, { throwIfNoEntry: false }) !== undefined;

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** True when `.odin/artifacts` (or a `.odin` link above it) is at `root`. */
const hasOwnArtifacts = (root: AbsPath): boolean =>
	isThere(join(root, ".odin", "artifacts")) ||
	lstatSync(join(root, ".odin"), {
		throwIfNoEntry: false,
	})?.isSymbolicLink() === true;

const isLinked = (repo: Repo): boolean =>
	realPath(repo.gitDir) !== realPath(repo.commonDir);

/** The home of `repo`'s `.odin/` (see the header). */
export const homeOf = (repo: Repo): Home => {
	const own = { root: repo.root, diagnostics: [] };
	if (hasOwnArtifacts(repo.root) || !isLinked(repo)) return own;
	let main: AbsPath | null;
	try {
		const [first] = listWorktrees(repo.root);
		main = first && !first.bare ? realPath(first.path) : null;
	} catch (error) {
		return {
			root: repo.root,
			diagnostics: [`.odin/ read from this worktree: ${messageOf(error)}`],
		};
	}
	if (main === null || main === repo.root) return own;
	return {
		root: main,
		diagnostics: [`.odin/ read from the main checkout ${main}`],
	};
};
