// repo-view.mjs: a commit's files as the slice preflight reads them: its tree, the text of
// any file in it, and where a path written in a contract lives there.
//
// Each view keeps `located`, the tests locateIn placed in it (`{ path, title }` by
// `[path, title]`): the slice preflight hands them to the Python facts shadow
// (facts/shadow.mjs).
//
// Both views of a pair share `facts`, the run's Python facts session
// (facts/python-session.mjs): for a `.py` file, where a test is (locateIn), whether the
// file holds it (holdsIn), the ids a title names (idsIn) and the tests named after a
// behavior (titlesIn) are the ast facts' answers, the text scanner only a marked fallback
// (facts/python-tests.mjs). The slice's changed test files of both sides are queued (read
// in one git call per side) for the session's next call; queueTests adds the ones a
// contract names, so one call holds every file a run asks about and no other.
//
// Importable: git, pathList, repoViews, resolveTestPath, locateIn, holdsIn, idsIn,
// titlesIn, describeTitlesIn, queueTests.

import { spawnSync } from "node:child_process";
import { pythonFacts } from "./facts/python-session.mjs";
import {
	holdsPython,
	locatePython,
	pythonIds,
	pythonTitlesFor,
} from "./facts/python-tests.mjs";
import { isTest } from "./source-vocab.mjs";
import { locateTest } from "./test-ranges.mjs";
import {
	hasTitle,
	isPython,
	testIds,
	titlesStartingWith,
} from "./test-titles.mjs";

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

/** True when `view` answers for the file at `path` from the Python facts. */
const byFacts = (view, path) => view.facts !== undefined && isPython(path);

/** locateTest on the text of `path` in `view` (none read as empty), noted in the view's
    `located` when it keeps one; a `.py` file's answer is the facts' (locatePython: maybe
    `unsure`, or `{ ok: false, broken }`). */
export const locateIn = (view, path, title) => {
	view.located?.set(JSON.stringify([path, title]), { path, title });
	const source = view.sourceOf(path) ?? "";
	return byFacts(view, path)
		? locatePython(view.facts, path, source, title)
		: locateTest(source, title, path);
};

/** True when the file at `path` of `view` holds the test `title` (test-titles.mjs
    hasTitle); for a `.py` file the facts' answer, null when they are broken. */
export const holdsIn = (view, path, title) => {
	const source = view.sourceOf(path) ?? "";
	return byFacts(view, path)
		? holdsPython(view.facts, path, source, title)
		: hasTitle(source, title, path);
};

/** The test ids `title` names in the file at `path` of `view` (test-titles.mjs testIds);
    for a `.py` file from the facts. */
export const idsIn = (view, path, title) => {
	const source = view.sourceOf(path) ?? "";
	return byFacts(view, path)
		? pythonIds(view.facts, path, source, title)
		: testIds(source, title, path);
};

/** The strings starting `<id>:` in the JS/TS file at `path` of `view`, each with where
    locateTest places it. */
const placedTitles = (view, path, id) => {
	const source = view.sourceOf(path) ?? "";
	return titlesStartingWith(source, id, path).map((title) => ({
		title,
		at: locateTest(source, title, path),
	}));
};

/** True when locateTest read a title only as a describe's: no test holds it, and no
    comment does (a test commented out is kept, so the checks report it lost). */
const isOnlyDescribe = (at) => at.describe === true && !at.commented;

/** The titles named after the behavior `id` in the file at `path` of `view`
    (test-titles.mjs titlesStartingWith); for a `.py` file from the facts. In any other
    file every such string except one locateTest positively reads as a describe's title
    (odin#68): a title it cannot place (a fixture's `adminTest(...)`, a variable, a
    wrapper, `bench`) stays a test, so it is re-proved or reported, never dropped. */
export const titlesIn = (view, path, id) => {
	if (byFacts(view, path))
		return pythonTitlesFor(view.facts, path, view.sourceOf(path) ?? "", id);
	if (isPython(path))
		return titlesStartingWith(view.sourceOf(path) ?? "", id, path);
	return placedTitles(view, path, id)
		.filter(({ at }) => !isOnlyDescribe(at))
		.map(({ title }) => title);
};

/** The describe titles starting `<id>:` in the JS/TS file at `path` of `view` that title
    no test (locateTest's `describe`), which titlesIn leaves out; none in a `.py` file. */
export const describeTitlesIn = (view, path, id) =>
	isPython(path)
		? []
		: placedTitles(view, path, id)
				.filter(({ at }) => isOnlyDescribe(at))
				.map(({ title }) => title);

/** The texts of the root-relative `paths` at `commit`, read by one `git cat-file
    --batch`: a Map(path -> text), a path that is no blob left out (a name holding a line
    break cannot be asked this way, and is left out too). */
const filesAt = (root, commit, paths) => {
	const asked = paths.filter((path) => !/[\r\n]/.test(path));
	const texts = new Map();
	if (asked.length === 0) return texts;
	const res = spawnSync("git", ["cat-file", "--batch"], {
		cwd: root,
		input: asked.map((path) => `${commit}:${path}\n`).join(""),
		maxBuffer: 256 * 1024 * 1024,
	});
	if (res.status !== 0) return texts;
	const out = res.stdout;
	let at = 0;
	for (const path of asked) {
		const end = out.indexOf(10, at);
		if (end < 0) break;
		const [, type, size] = out.subarray(at, end).toString("utf-8").split(" ");
		at = end + 1;
		if (size === undefined) continue;
		const bytes = Number(size);
		if (type === "blob")
			texts.set(path, out.subarray(at, at + bytes).toString("utf-8"));
		at += bytes + 1;
	}
	return texts;
};

/** The file tree at `commit` (root-relative), a reader of its files and `prime(paths)`,
    which reads every one of `paths` not read yet in one git call. */
const treeAt = (root, commit) => {
	const files = new Map();
	return {
		prime: (paths) => {
			const unread = paths.filter((path) => !files.has(path));
			for (const [path, text] of filesAt(root, commit, unread))
				files.set(path, text);
		},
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

/** The Python files among `paths` (root-relative) in each of `views`, with that side's
    text, each side read in one git call. A file the same on both sides is parsed once. */
const pythonFiles = (views, paths) =>
	views.flatMap((view) => {
		const held = paths.filter((p) => isPython(p) && view.tree.has(p));
		view.prime(held);
		return held.map((path) => ({ path, source: view.sourceOf(path) ?? "" }));
	});

/** Queue for the facts' next call the Python test files the contract paths `written`
    resolve to (resolveTestPath) on each side of `views`, or, for one missing on a side,
    the path `renamed(view, written)` gives (where a later commit renamed it, or null):
    the files a run will ask about beyond the ones its slice changed. */
export const queueTests = (views, written, renamed = () => null) =>
	views.base.facts.queue(() => {
		const sides = [views.base, views.candidate];
		const pathIn = (view, w) => {
			const where = resolveTestPath(view, w);
			return where.missing ? renamed(view, w) : where.path;
		};
		const paths = sides.flatMap((view) =>
			written.map((w) => pathIn(view, w)).filter(Boolean),
		);
		return pythonFiles(sides, [...new Set(paths)]);
	});

/** The paths of one `git diff` from the base to the candidate; a git failure throws with
    its own message, so a change set that cannot be told never reads as an empty one. */
const diffPaths = (root, args, base, candidate) => {
	try {
		return pathList(root, ["diff", "-z", ...args, base, candidate]);
	} catch (error) {
		throw new Error(`changed files cannot be told: ${error.message}`);
	}
};

/** The files the slice renamed: a Map(candidate path -> base path). */
const renamesOf = (root, base, candidate) => {
	const words = diffPaths(
		root,
		["-M", "--diff-filter=R", "--name-status"],
		base,
		candidate,
	);
	const renames = new Map();
	for (let at = 0; at < words.length; at += 3)
		renames.set(words[at + 2], words[at + 1]);
	return renames;
};

/** The candidate's and the base's trees, each with the files the slice changed,
    root-relative: `{ candidate, base }`, each `{ tree, changed, sourceOf, facts }`.
    `facts` is the run's Python facts session (a new one over `root` when left out). The
    candidate's view also has `base`, the base's, and `renamedFrom()`, the files the slice
    renamed (renamesOf, read once, when first asked), for changed-tests.mjs. */
export const repoViews = (
	root,
	base,
	candidate,
	facts = pythonFacts({ root }),
) => {
	const changed = new Set(
		diffPaths(root, ["--name-only", "--no-renames"], base, candidate),
	);
	const baseView = { ...treeAt(root, base), changed, facts };
	let renames;
	const views = {
		candidate: {
			...treeAt(root, candidate),
			changed,
			facts,
			base: baseView,
			renamedFrom: () => {
				renames ??= renamesOf(root, base, candidate);
				return renames;
			},
		},
		base: baseView,
	};
	facts.queue(() =>
		pythonFiles(
			[views.base, views.candidate],
			[...changed].filter((path) => isTest(path)),
		),
	);
	return views;
};
