// preserve-remove.ts: how `odin preserve --remove` (preserve.ts) removes a linked
// worktree once its evidence is copied and read back. It removes links before deleting
// a worktree so their targets are never touched (pnpm's node_modules is full of them):
//
//   1. the refusals git would give are checked first, so no link is removed for a
//      worktree git then keeps: a lock (`<git-dir>/locked`), a submodule (a gitlink in
//      the index or `<git-dir>/modules`), modified or untracked files (`git status
//      --porcelain --ignore-submodules=none`)
//   2. the whole worktree and its git dir are walked with lstat, never entering a link
//      (preserve-walk.ts); a link git tracks is left to git, which checks it out and
//      removes it as a link
//   3. each other link is removed itself, never its target
//   4. `git worktree remove <top>` runs (never --force)
//
// A walk that fails, or a link that cannot be removed, stops before git runs. A refusal
// git still gives after step 3 names the links already removed.
//
// Importable: removeWorktree, Removal.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { gitProblem, runGit } from "./git.ts";
import type { Worktree } from "./preserve-sources.ts";
import { unlinkEach, walkTree } from "./preserve-walk.ts";

/** The outcome: removed, with the links removed first (worktree paths, and git-dir
    ones as `<git-dir>/...`), or why not and whether git itself refused. */
export type Removal =
	| { readonly removed: true; readonly links: readonly string[] }
	| {
			readonly removed: false;
			readonly refused: boolean;
			readonly why: string;
	  };

const LINK_MODE = "120000";
const GITLINK_MODE = "160000";

/** The index's entries as `[mode, path]`; a failed listing is thrown. */
const indexEntries = (wt: Worktree): [string, string][] => {
	const run = runGit(wt.top, ["ls-files", "-s", "-z"]);
	if (!run.ok) throw new Error(`git ls-files failed: ${gitProblem(run)}`);
	return run.stdout
		.split("\0")
		.filter(Boolean)
		.map((line) => {
			const tab = line.indexOf("\t");
			return [line.slice(0, line.indexOf(" ")), line.slice(tab + 1)];
		});
};

/** Why git would refuse to remove `wt`, or null. */
const refusalOf = (
	wt: Worktree,
	entries: readonly [string, string][],
): string | null => {
	if (existsSync(join(wt.gitDir, "locked"))) return "the worktree is locked";
	if (
		entries.some(([mode]) => mode === GITLINK_MODE) ||
		existsSync(join(wt.gitDir, "modules"))
	)
		return "working trees containing submodules cannot be removed";
	const status = runGit(wt.top, [
		"status",
		"--porcelain",
		"--ignore-submodules=none",
	]);
	if (!status.ok) return `git status failed: ${gitProblem(status)}`;
	if (status.stdout.trim() !== "")
		return "the worktree has modified or untracked files";
	return null;
};

/** Every link to remove: the worktree's untracked ones, then the git dir's. */
const linksOf = (
	wt: Worktree,
	entries: readonly [string, string][],
): { readonly shown: string[]; readonly abs: string[] } => {
	const tracked = new Set(
		entries.filter(([mode]) => mode === LINK_MODE).map(([, path]) => path),
	);
	const inTree = walkTree(wt.top).links.filter((path) => !tracked.has(path));
	const inGitDir = walkTree(wt.gitDir).links;
	return {
		shown: [...inTree, ...inGitDir.map((path) => `<git-dir>/${path}`)],
		abs: [
			...inTree.map((path) => join(wt.top, ...path.split("/"))),
			...inGitDir.map((path) => join(wt.gitDir, ...path.split("/"))),
		],
	};
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** Removes `wt` from `cwd` as the header says; never throws. */
export const removeWorktree = (wt: Worktree, cwd: string): Removal => {
	let links: { readonly shown: string[]; readonly abs: string[] };
	try {
		const entries = indexEntries(wt);
		const refusal = refusalOf(wt, entries);
		if (refusal !== null)
			return { removed: false, refused: true, why: refusal };
		links = linksOf(wt, entries);
	} catch (error) {
		return {
			removed: false,
			refused: false,
			why: `cannot walk the worktree for links: ${messageOf(error)}`,
		};
	}
	const stuck = unlinkEach(links.abs);
	if (stuck !== null)
		return {
			removed: false,
			refused: false,
			why: `cannot remove the link ${stuck}`,
		};
	const run = runGit(cwd, ["worktree", "remove", wt.top]);
	if (!run.ok)
		return {
			removed: false,
			refused: true,
			why: `${gitProblem(run)} (after removing the links ${links.shown.join(", ") || "none"})`,
		};
	return { removed: true, links: links.shown };
};
