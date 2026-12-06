// decision-home.ts — the one place that decides where the decision log
// (`.odin/decisions/log/`, decision-log.ts) lives for a worktree (W3 F3b B1). `odin
// decide` writes there; `odin packet` section 4 and 6 (packet-decisions.ts) and `odin
// status --brief` (status-brief.ts) read there, so a decision is never written to one
// checkout and looked for in another.
//
// The home is the main checkout when the log is gitignored in a linked worktree (it
// would be lost with the worktree), else the worktree's own top folder. The main
// checkout is the folder above a common git dir named `.git`; a bare repository has
// none, so the worktree keeps its own log. The team profile of `odin init` tracks
// `.odin/decisions/` (init-ignore.ts), so there each worktree keeps its own log too, and
// it is committed with the work (odin#25). decisionLogHome throws when git fails
// (outside a repository, or `git check-ignore` refusing): a reader turns that into a
// broken read, never into "no decision".
//
// Importable: decisionLogHome.

import { basename, dirname } from "node:path";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { LOG_DIR } from "./decision-log.ts";
import { gitProblem, gitTop, runGit } from "./git.ts";
import type { AbsPath } from "./packet-types.ts";

/** The trimmed output of a git call in `cwd`; throws when it fails. */
const gitOut = (cwd: AbsPath, args: readonly string[]): string => {
	const run = runGit(cwd, args);
	if (!run.ok) throw new Error(`git ${args[0]} failed: ${gitProblem(run)}`);
	return run.stdout.trim();
};

/** True when git ignores the decision log in the worktree `root`. */
const logIgnored = (root: AbsPath): boolean => {
	const probe = `${LOG_DIR}/probe.md`;
	const run = runGit(root, ["check-ignore", "-q", "--no-index", "--", probe]);
	if (run.status === 0) return true;
	if (run.status === 1) return false;
	throw new Error(`git check-ignore failed: ${gitProblem(run)}`);
};

/** The canonical folder holding the decision log of the worktree `dir` is in (see the
    header). Throws outside a repository or when git fails. */
export const decisionLogHome = (dir: AbsPath): AbsPath => {
	const root = realPosix(gitTop(dir));
	const common = realPosix(
		gitOut(root, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
	);
	const main = basename(common) === ".git" ? dirname(common) : null;
	return main !== null && main !== root && logIgnored(root) ? main : root;
};
