// integration-refs.ts: the refs a feature's work is merged into, the one list the base of
// a first slice (call-context.ts integrationBase), the merges of the target
// (target-merge.ts) and the features left out as finished (next-finished.ts) read:
//   - `origin/HEAD` and `main`, those that exist;
//   - with neither, and no remote-tracking branch, `master`, else the only branch there is.
// Any other repository has none that is certain, and nameDefault says what settles it.
//
// Importable: integrationRefs, NO_REFS, nameDefault.

import type { AbsPath } from "./packet-types.ts";
import { readGit } from "./status-git.ts";

export const NO_REFS = "no origin/HEAD, main or master";

const exists = (root: AbsPath, ref: string): boolean =>
	readGit(root, ["rev-parse", "--verify", "-q", `${ref}^{commit}`]).ok;

/** The short names of the refs under `folder` (`refs/heads`), none when git fails. */
const namesIn = (root: AbsPath, folder: string): readonly string[] => {
	const format = "--format=%(refname:lstrip=2)";
	const run = readGit(root, ["for-each-ref", format, folder]);
	return run.ok ? run.stdout.split("\n").filter(Boolean) : [];
};

/** `master`, else the only branch, of a repository that knows no remote's branches. With a
    remote either may be a leftover: only `origin/HEAD` says which branch is its default. */
const localDefault = (root: AbsPath): readonly string[] => {
	if (namesIn(root, "refs/remotes").length > 0) return [];
	if (exists(root, "master")) return ["master"];
	const branches = namesIn(root, "refs/heads");
	return branches.length === 1 ? branches : [];
};

/** The integration refs of the repository at `root` (see the header); none when nothing
    tells its default branch. */
export const integrationRefs = (root: AbsPath): readonly string[] => {
	const usual = ["origin/HEAD", "main"].filter((ref) => exists(root, ref));
	return usual.length > 0 ? usual : localDefault(root);
};

/** The fetch that brings every branch of origin: a single-branch clone, or a repository
    that only pushed, does not have the default one, and a shallow one no common commit. */
const fetchAll = (root: AbsPath): string => {
	const run = readGit(root, ["rev-parse", "--is-shallow-repository"]);
	const depth = run.stdout.trim() === "true" ? " --unshallow" : "";
	return `git fetch${depth} origin '+refs/heads/*:refs/remotes/origin/*'`;
};

/** What a person does when the repository at `root` has no integration ref. With branches
    of origin known, git asks origin for its default one; else nothing here can tell, so no
    branch is named: the person gives the base to `preflight`, the call that takes it. */
export const nameDefault = (root: AbsPath, preflight: string): string =>
	namesIn(root, "refs/remotes/origin").length > 0
		? `a person runs \`${fetchAll(root)}\` and then \`git remote set-head origin -a\`, so that git knows the default branch of origin, then runs odin next again`
		: `nothing here says which branch the work goes into, so once the work is committed a person gives its base: \`${preflight}\`, then runs odin next again`;
