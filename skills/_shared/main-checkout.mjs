// main-checkout.mjs: the main checkout behind a linked worktree, and the `.odin/` files
// that are only there. Pure `fs`, never git: the hooks that run after every Read use it.
//
// Where a worktree's git folders are comes from the `.git` entry at its top: a folder is
// itself the git dir; a file (a linked worktree or a submodule) names its `gitdir:`, whose
// `commondir` file, which only a linked worktree has, names the common dir. The main
// checkout is the folder above a common dir named `.git`; a bare repository (`core.bare`,
// as src/status-home.ts decides it from git) has none.
//
// A `.odin/` path is looked for in the worktree, then at the same place in the main
// checkout: `.odin/` is usually gitignored, so the files `odin status` reads there and
// names `.odin/...` are not in the worktree.
//
// Importable: repoRootOf, gitFoldersOf, mainCheckoutOf, checkoutHolding, foundPath.

import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import {
	basename,
	dirname,
	isAbsolute,
	join,
	relative,
	resolve,
} from "node:path";
import { isBare } from "./bare-repo.mjs";
import { noteCheckout } from "./checkout-notes.mjs";
import { realArg, realPosix } from "./real-path.mjs";

/** Whether `dir` holds a `.git` entry. A `dir` that is a file (the walk starts at the
    touched file itself) reads as none: POSIX answers ENOTDIR there, where Windows
    answers "no entry". */
const hasGit = (dir) => {
	try {
		return (
			lstatSync(join(dir, ".git"), { throwIfNoEntry: false }) !== undefined
		);
	} catch (error) {
		if (error?.code === "ENOTDIR") return false;
		throw error;
	}
};

/** The nearest folder at or above `start` (absolute) holding a `.git` folder or file,
    or null when none does. `start` need not exist (a file about to be written). */
export function repoRootOf(start) {
	let dir = resolve(start);
	for (;;) {
		if (hasGit(dir)) return dir;
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

const GITDIR_LINE = /^gitdir:\s*(.+?)\s*$/m;

/** The git folders of the repository whose top folder is `root`: `{ common, linked }`
    (`linked` for a linked worktree), or `{ problem }` when its `.git` is a link (never
    followed) or its `.git` file cannot be read. */
export function gitFoldersOf(root) {
	const dotGit = join(root, ".git");
	try {
		const entry = lstatSync(dotGit);
		if (entry.isSymbolicLink())
			return { problem: `${dotGit} is a link, never followed` };
		if (entry.isDirectory()) return { common: dotGit, linked: false };
		const named = readFileSync(dotGit, "utf-8").match(GITDIR_LINE)?.[1];
		if (named === undefined) return { problem: `${dotGit} names no gitdir` };
		const gitdir = resolve(root, named);
		const commondir = join(gitdir, "commondir");
		if (!existsSync(commondir)) return { common: gitdir, linked: false };
		const shared = readFileSync(commondir, "utf-8").trim();
		const common = isAbsolute(shared) ? shared : resolve(gitdir, shared);
		return { common, linked: true };
	} catch (error) {
		return { problem: `cannot read ${dotGit} (${error?.code ?? error})` };
	}
}

/** The main checkout (realPosix) of the linked worktree whose top folder is `root`; null
    when `root` is no linked worktree, or its repository is bare. Also null, with a note
    (checkout-notes.mjs), when the git folder is kept elsewhere (`--separate-git-dir`, a
    submodule), which leaves no trace of the main checkout here. Throws when the `.git`
    file there does not say. */
export const mainCheckoutOf = (root) => {
	const entry = lstatSync(join(root, ".git"), { throwIfNoEntry: false });
	if (entry?.isFile() !== true) return null;
	const { common, linked, problem } = gitFoldersOf(root);
	if (problem !== undefined)
		throw new Error(`cannot tell the main checkout: ${problem}`);
	if (!linked || isBare(common)) return null;
	if (basename(common) === ".git") return realPosix(dirname(common));
	noteCheckout(
		`cannot tell the main checkout of this worktree: its git folder ${realPosix(common)} is kept apart from it; a .odin/ that is only there (.odin/config.json too) is not read here`,
	);
	return null;
};

/** The common git dir of the checkout at `root`, or undefined when it cannot be told. */
const commonOf = (root) => {
	const { common } = gitFoldersOf(root);
	return common && realPosix(common);
};

/** The top folder of the checkout that holds the file `path`, when that is one of the same
    repository as the checkout at `root` (the main one, or another worktree); else `root`. */
export const checkoutHolding = (path, root) => {
	const own = repoRootOf(dirname(path));
	if (own === null) return root;
	const common = commonOf(own);
	return common !== undefined && common === commonOf(root) ? own : root;
};

const isFile = (path) =>
	statSync(path, { throwIfNoEntry: false })?.isFile() === true;

/** The place of `abs` in the main checkout when it is a `.odin/` path of a linked
    worktree, else null. */
const twinOf = (abs, cwd) => {
	const root = repoRootOf(cwd);
	if (root === null) return null;
	const rel = relative(realPosix(root), realPosix(abs)).replaceAll("\\", "/");
	if (!rel.startsWith(".odin/")) return null;
	const main = mainCheckoutOf(root);
	return main === null ? null : `${main}/${rel}`;
};

/** The file `given` (from `cwd`) names: `given` as it is, or, when no file is there and it
    is a `.odin/` path of a linked worktree, the same file in the main checkout (absolute)
    when that is there. A file in neither place comes back as given, for the caller to
    refuse in its own words. */
export const foundPath = (given, cwd = process.cwd()) => {
	const abs = realArg(given, cwd);
	if (isFile(abs)) return given;
	const twin = twinOf(abs, cwd);
	return twin !== null && isFile(twin) ? twin : given;
};
