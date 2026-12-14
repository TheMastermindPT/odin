// repo-unchanged.mjs: did a run leave its repository as it was seeded? Used by
// grade-artifact.mjs for a case with `checks.repo_unchanged: true`.
//
// Unchanged means HEAD is still the base commit and git status lists nothing, untracked
// files included; ignored paths (`.odin/*` in a seeded repository) do not count. A
// missing base or a git call that fails is `not checked`, which is never unchanged.
//
// Importable-only: no CLI. Importable: repoUnchanged.

import { spawnSync } from "node:child_process";

/** git's stdout in `repo`; throws with git's own reason when it cannot answer. */
const git = (repo, args) => {
	const run = spawnSync("git", ["--no-optional-locks", ...args], {
		cwd: repo,
		encoding: "utf-8",
		windowsHide: true,
	});
	if (run.error) throw run.error;
	if (run.status !== 0)
		throw new Error(run.stderr.trim().split("\n")[0] || `exit ${run.status}`);
	return run.stdout;
};

/** `{ passed, evidence }` for `repo` against the commit `base` it started from. */
export function repoUnchanged(repo, base) {
	if (!repo || !base)
		return { passed: false, evidence: "not checked: no repository or base" };
	try {
		const head = git(repo, ["rev-parse", "HEAD"]).trim();
		const files = git(repo, [
			"status",
			"--porcelain",
			"-z",
			"--no-renames",
			"--untracked-files=all",
		])
			.split("\0")
			.filter(Boolean);
		const changes = [
			...(head === base ? [] : [`new commit ${head}`]),
			...files,
		];
		return {
			passed: changes.length === 0,
			evidence: changes.length === 0 ? "unchanged" : changes.join("; "),
		};
	} catch (error) {
		return { passed: false, evidence: `not checked: ${error.message}` };
	}
}
