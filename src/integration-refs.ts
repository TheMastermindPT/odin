// integration-refs.ts: the refs a feature's work is merged into, the one list the base of
// a first slice (call-context.ts integrationBase), the merges of the target
// (target-merge.ts) and the features left out as finished (next-finished.ts) read:
//   - `origin/HEAD` and `main`, those that exist;
//   - with neither, `master`; without that one too, the only branch of a repository that
//     has a single branch and no remote-tracking one: nothing else can be the default.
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

/** The only branch of a repository with no other and no remote-tracking one. */
const soleBranch = (root: AbsPath): readonly string[] => {
	const branches = namesIn(root, "refs/heads");
	const isSole =
		branches.length === 1 && namesIn(root, "refs/remotes").length === 0;
	return isSole ? branches : [];
};

/** The integration refs of the repository at `root` (see the header); none when nothing
    tells its default branch. */
export const integrationRefs = (root: AbsPath): readonly string[] => {
	const usual = ["origin/HEAD", "main"].filter((ref) => exists(root, ref));
	if (usual.length > 0) return usual;
	return exists(root, "master") ? ["master"] : soleBranch(root);
};

/** What a person runs when the repository at `root` has no integration ref: git reads
    `origin/HEAD` from a remote whose branches it knows; a local repository renames its
    default branch, named here when only one can be it beside the checked-out one. */
export const nameDefault = (root: AbsPath): string => {
	if (namesIn(root, "refs/remotes/origin").length > 0)
		return "a person runs `git remote set-head origin -a`, so that git knows the default branch of origin, then runs odin next again";
	const head = readGit(root, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
	const others = namesIn(root, "refs/heads").filter(
		(name) => name !== head.stdout.trim(),
	);
	const name = others.length === 1 ? others[0] : "<the default branch>";
	return `a person gives the default branch the name odin looks for with \`git branch -m ${name} main\`, then runs odin next again`;
};
