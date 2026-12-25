// skills/_shared/import-red.mjs — whether a pytest load failure in a reprove-red run is
// the slice's expected red (issue draft 20261123-231126-941be8d9): a test or a
// conftest that imports what the slice adds cannot load on the base, so pytest stops
// with exit 2 (a test module) or exit 4 (a conftest) before any test runs. Such a failure
// is red only when the error names a module or a name the slice adds: the module has a
// file at the slice commit and none at the base, or the name is in the module's file at
// the slice commit and not at the base. A module that calls a class or a function with a
// keyword argument the slice adds (a new dataclass field, a new parameter; odin#56) fails
// the same way with a TypeError: red only when a file the slice changes declares that
// keyword on that class or function and did not at the base (keyword-red.mjs). Anything
// else (a missing dependency, a syntax error) stays broken
// (degrade-distinguishes-broken).

import { addedKeywordFileIn, keywordOwner } from "./keyword-red.mjs";

const IMPORT_ERRORS = [
	{
		re: /^ModuleNotFoundError: No module named '([^']+)'/,
		of: (m) => ({ module: m[1] }),
	},
	{
		re: /^ImportError: cannot import name '([^']+)' from '([^']+)'/,
		of: (m) => ({ module: m[2], name: m[1] }),
	},
	{
		re: /^AttributeError: module '([^']+)' has no attribute '([^']+)'/,
		of: (m) => ({ module: m[1], name: m[2] }),
	},
	{
		// Python 3.10+ names the callable by its qualified name (keyword-red.mjs).
		re: /^TypeError: ((?:[\w<>]+\.)*[\w<>]+)\(\) got an unexpected keyword argument '(\w+)'/,
		of: (m) => keywordOwner(m[1], m[2]),
	},
];

/** The import error a load failure's reason states: `{ message, module, name? }`, or
    `{ message, keyword, owner, kind, within? }` for an unexpected keyword argument
    (keyword-red.mjs), with the message cut
    before the file path an `ImportError` adds; undefined otherwise. */
export const importErrorOf = (reason) => {
	for (const { re, of } of IMPORT_ERRORS) {
		const match = re.exec(reason);
		const read = match && of(match);
		if (read) return { message: match[0], ...read };
	}
	return undefined;
};

const slashed = (module) => module.replaceAll(".", "/");

/** The `.py` files at a revision that make up `module` (a module file, or any file of
    its package), at the top folder or below another folder (a `src/` layout). */
const moduleTree = (files, module) => {
	const p = slashed(module);
	return files.filter(
		(file) =>
			file.endsWith(".py") &&
			(file === `${p}.py` ||
				file.startsWith(`${p}/`) ||
				file.endsWith(`/${p}.py`) ||
				file.includes(`/${p}/`)),
	);
};

/** The files that define `module` itself: its module file or its package's
    `__init__.py`. */
const moduleFiles = (files, module) => {
	const p = slashed(module);
	return files.filter((file) =>
		[`${p}.py`, `${p}/__init__.py`].some(
			(own) => file === own || file.endsWith(`/${own}`),
		),
	);
};

/** The first file of `module` matching `accept` that the slice adds: one at the commit
    while the base has none. */
const addedModuleIn = ({ baseFiles, commitFiles }, module, accept) =>
	moduleTree(baseFiles, module).length === 0
		? moduleTree(commitFiles, module).find(accept)
		: undefined;

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The commit file matching `accept` where the slice adds `name` to `module`: a word in
    a file of the module at the commit, in none of the module's files at the base (which
    must exist). */
const addedNameFileIn = (trees, { module, name }, accept) => {
	const before = moduleFiles(trees.baseFiles, module);
	if (before.length === 0) return undefined;
	const word = new RegExp(`(?<![\\w])${escapeRegExp(name)}(?![\\w])`);
	if (before.some((file) => word.test(trees.textAt(trees.base, file)))) {
		return undefined;
	}
	return moduleFiles(trees.commitFiles, module)
		.filter(accept)
		.find((path) => word.test(trees.textAt(trees.commit, path)));
};

const IN_SRC = /(^|\/)src\//;

/** The non-red reason for an un-overlaid test-support file, in Python or JS/TS
    (js-import-red.mjs); `--support` takes one under `src/` only when the slice's
    approved contract names it (src-support.mjs). */
export const unoverlaidWhy = (file) =>
	IN_SRC.test(file)
		? `un-overlaid test-support file ${file}: --support ${file} overlays it when the slice's approved contract names it`
		: `un-overlaid test-support file ${file}: re-run with --support ${file}`;

/** The file in `excluded` (un-overlaid test-support paths) matching what `error` says
    is missing from the base, or undefined. */
const unoverlaidSupportFile = (error, trees, excluded) => {
	if (excluded.size === 0) return undefined;
	const isExcluded = (file) => excluded.has(file);
	if (error.keyword !== undefined) {
		return addedKeywordFileIn(trees, error, isExcluded);
	}
	if (error.name === undefined) {
		return addedModuleIn(trees, error.module, isExcluded);
	}
	return (
		addedModuleIn(trees, `${error.module}.${error.name}`, isExcluded) ??
		addedNameFileIn(trees, error, isExcluded)
	);
};

/** What the slice adds that `error` names (a file, `<name> in <file>`, or `<keyword> to
    <owner> in <file>`), ignoring un-overlaid test-support paths (`trees.notOverlaid`);
    undefined when `error` matches an un-overlaid test-support file or names nothing the
    slice adds outside those paths.
    `trees` holds `baseFiles` and `commitFiles` (paths at each revision), `base`,
    `commit`, `textAt(rev, path)`, optional `changedFiles` (paths the slice changes)
    and optional `notOverlaid` (repo-relative POSIX paths). */
export const sliceAddition = (error, trees) => {
	const excluded = new Set(trees.notOverlaid ?? []);
	if (unoverlaidSupportFile(error, trees, excluded)) return undefined;
	const notExcluded = (file) => !excluded.has(file);
	if (error.keyword !== undefined) {
		const file = addedKeywordFileIn(trees, error, notExcluded);
		return file && `${error.keyword} to ${error.owner} in ${file}`;
	}
	if (error.name === undefined) {
		return addedModuleIn(trees, error.module, notExcluded);
	}
	const sub = addedModuleIn(
		trees,
		`${error.module}.${error.name}`,
		notExcluded,
	);
	if (sub) return sub;
	const file = addedNameFileIn(trees, error, notExcluded);
	return file && `${error.name} in ${file}`;
};

/** One `load-error:` line per load failure and whether they all are the slice's import
    red: `{ red, lines }`. `reasons` are the failures' one-line reasons. */
export const judgeLoadErrors = (reasons, trees) => {
	const excluded = new Set(trees.notOverlaid ?? []);
	const judged = [...new Set(reasons)].map((reason) => {
		const error = importErrorOf(reason);
		const supportFile = error && unoverlaidSupportFile(error, trees, excluded);
		if (supportFile) {
			return {
				red: false,
				line: `load-error: ${error.message} (${unoverlaidWhy(supportFile)})`,
			};
		}
		const added = error && sliceAddition(error, trees);
		if (added) {
			return {
				red: true,
				line: `load-error: ${error.message} (the slice adds ${added})`,
			};
		}
		return {
			red: false,
			line: `load-error: ${reason} (not an import of something the slice adds)`,
		};
	});
	return {
		red: judged.length > 0 && judged.every(({ red }) => red),
		lines: judged.map(({ line }) => line),
	};
};
