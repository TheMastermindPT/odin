// _odin-presence.mjs — does a repository use odin? It does when `odin init` left an
// `.odin` folder at the top of its work tree, or at the top of its main worktree:
// a linked worktree of a repository that ignores `.odin/` has none of its own.
// The outward-action hook gates commits and branch creations only there, and the
// approval recorder marks branches only there.
//
// Importable: odinPresence.

import { existsSync, lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { repositoryTop } from "./_git-folder.mjs";
import { commonDirOf } from "./_guidance-seen.mjs";

/** `{ present }` for the repository `dir` is in, or `{ problem }` when that cannot
    be told; an unsure case is never read as absent (degrade-distinguishes-broken).
    A directory in no repository is absent. The directory is read by its real
    path, as git reads it: a link into an odin repository leads there. No git
    runs. */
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
	// A common dir not named `.git` belongs to a bare repository: no main worktree.
	if (basename(shared.common) !== ".git") return { present: false };
	return { present: hasOdinFolder(dirname(shared.common)) };
}

/** Any `.odin` entry counts, so a link or an odd file keeps the gate on. */
const hasOdinFolder = (top) =>
	lstatSync(join(top, ".odin"), { throwIfNoEntry: false }) !== undefined;
