// repo-view.mjs: a commit's files as the slice preflight reads them: its tree, the text of
// any file in it, and where a path written in a contract lives there.
//
// Each view keeps `located`, the tests locateIn placed in it (`{ path, title }` by
// `[path, title]`): the slice preflight hands them to the Python facts shadow
// (facts/shadow.mjs).
//
// Importable: git, pathList, repoViews, resolveTestPath, locateIn.

import { spawnSync } from "node:child_process";
import { locateTest } from "./test-ranges.mjs";

/** One git call at `root`, its result as spawnSync gives it. */
export const git = (root, args) =>
	spawnSync("git", args, {
		cwd: root,
		encoding: "utf-8",
		maxBuffer: 64 * 1024 * 1024,
	});

/** git's NUL-separated path list for `args` run at `root`; throws when git fails. */
export const pathList = (root, args) => {
	const res = git(root, args);
	if (res.status !== 0)
		throw new Error(
			`git ${args[0]} failed: ${res.stderr.trim().split("\n")[0]}`,
		);
	return res.stdout.split("\0").filter(Boolean);
};

/** The text of root-relative `path` at `commit` (a file the tree listing holds). */
const fileAt = (root, commit, path) => {
	const res = git(root, ["show", `${commit}:${path}`]);
	return res.status === 0 ? res.stdout : null;
};

const depth = (path) => path.split("/").length;

/** The shallowest of `paths` when exactly one is shallowest, else null. */
const shallowest = (paths) => {
	const least = Math.min(...paths.map(depth));
	const top = paths.filter((p) => depth(p) === least);
	return top.length === 1 ? top[0] : null;
};

/** Where a contract path lives in `repo` (a view), the same from any folder: the exact
    root-relative file; else the one file whose path ends with it (a contract written
    inside a plugin folder, or a bare file name); among several, the ones the slice
    changed, then the single shallowest (a generated mirror sits deeper). Returns
    `{ path, also }`, `{ missing }` or `{ ambiguous: [paths] }`. The run folder is never
    used. */
export const resolveTestPath = (repo, written) => {
	const wanted = written.replaceAll("\\", "/").replace(/^\.\//, "");
	if (repo.tree.has(wanted)) return { path: wanted, also: [] };
	const matches = [...repo.tree].filter((f) => f.endsWith(`/${wanted}`));
	if (matches.length === 0) return { missing: true };
	if (matches.length === 1) return { path: matches[0], also: [] };
	const touched = matches.filter((f) => repo.changed.has(f));
	const pool = touched.length ? touched : matches;
	const path = pool.length === 1 ? pool[0] : shallowest(pool);
	if (path === null) return { ambiguous: pool.sort() };
	return { path, also: matches.filter((f) => f !== path).sort() };
};

/** locateTest on the text of `path` in `view` (none read as empty), noted in the view's
    `located` when it keeps one. */
export const locateIn = (view, path, title) => {
	view.located?.set(JSON.stringify([path, title]), { path, title });
	return locateTest(view.sourceOf(path) ?? "", title, path);
};

/** The file tree at `commit` (root-relative) and a reader of its files. */
const treeAt = (root, commit) => {
	const files = new Map();
	return {
		located: new Map(),
		tree: new Set(
			pathList(root, [
				"ls-tree",
				"-r",
				"-z",
				"--name-only",
				"--full-tree",
				commit,
			]),
		),
		sourceOf: (path) => {
			if (!files.has(path)) files.set(path, fileAt(root, commit, path));
			return files.get(path);
		},
	};
};

/** The candidate's and the base's trees, each with the files the slice changed,
    root-relative: `{ candidate, base }`, each `{ tree, changed, sourceOf }`. */
export const repoViews = (root, base, candidate) => {
	const changed = new Set(
		pathList(root, [
			"diff",
			"--name-only",
			"-z",
			"--no-renames",
			base,
			candidate,
		]),
	);
	return {
		candidate: { ...treeAt(root, candidate), changed },
		base: { ...treeAt(root, base), changed },
	};
};
