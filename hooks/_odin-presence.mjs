// _odin-presence.mjs — does a repository use odin? It does when `odin init` left an
// `.odin` folder at the top of its work tree, or at the top of its main worktree:
// a linked worktree of a repository that ignores `.odin/` has none of its own.
// The outward-action hook gates commits and branch creations only there, and the
// approval recorder marks branches only there.
//
// Importable: odinPresence.

import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { runGit } from "./_git-branch.mjs";
import { repositoryTop } from "./_git-folder.mjs";
import { commonDirOf } from "./_guidance-seen.mjs";

/** `{ present }` for the repository `dir` is in, or `{ problem }` when that cannot
    be told; an unsure case is never read as absent (degrade-distinguishes-broken).
    A directory in no repository is absent. The directory is read by its real
    path, as git reads it: a link into an odin repository leads there. git runs
    only to read the config of a common dir not named `.git`. */
export function odinPresence(dir) {
	if (process.env.GIT_DIR || process.env.GIT_WORK_TREE)
		return { problem: "GIT_DIR or GIT_WORK_TREE is set" };
	try {
		return presenceAt(dir);
	} catch (err) {
		return { problem: `cannot read ${dir} (${err?.code ?? err?.message})` };
	}
}

function presenceAt(dir) {
	if (!existsSync(dir)) return { problem: `${dir} does not exist yet` };
	const top = repositoryTop(realpathSync.native(dir));
	if (top === null) return { present: false };
	if (hasOdinFolder(top)) return { present: true };
	const shared = commonDirOf(top);
	if (shared.problem) return { problem: shared.problem };
	const main = mainWorktreeOf(shared.common);
	if (main.problem) return main;
	return { present: main.top !== null && hasOdinFolder(main.top) };
}

/** `{ top }`: the main worktree of the repository whose common dir is `common`;
    null only for a repository git says is bare. `{ problem }` for any other
    layout it cannot place (a `--separate-git-dir` store with no
    `core.worktree`, a lost `commondir` file). */
function mainWorktreeOf(common) {
	if (basename(common) === ".git") return { top: dirname(common) };
	const bare = configValue(common, ["--type=bool", "core.bare"]);
	if (bare.problem) return bare;
	if (bare.value === "true") return { top: null };
	const worktree = configValue(common, ["--path", "core.worktree"]);
	if (worktree.problem) return worktree;
	if (worktree.value !== null) return { top: resolve(common, worktree.value) };
	return { problem: `cannot find the main worktree of ${common}` };
}

/** `{ value }` of a key in the config file of `common` (null when unset), or
    `{ problem }` when git could not read it. */
function configValue(common, args) {
	const file = join(common, "config");
	const key = args.at(-1);
	const res = runGit(common, [
		"config",
		"--file",
		file,
		...args.slice(0, -1),
		"--get",
		key,
	]);
	if (res.error) return { problem: `git could not run (${res.error})` };
	if (res.status === 0) return { value: res.out };
	if (res.status === 1) return { value: null };
	return { problem: `cannot read ${file}` };
}

/** Any `.odin` entry counts, so a link or an odd file keeps the gate on. */
const hasOdinFolder = (top) =>
	lstatSync(join(top, ".odin"), { throwIfNoEntry: false }) !== undefined;
