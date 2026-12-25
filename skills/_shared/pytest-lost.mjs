// pytest-lost.mjs: what is wrong with a call whose named test pytest did not find in the copy
// that ran (exit 4), and what to do about it, for pytest-stop.mjs. It reads the test files by
// their text, so it says only what that shows: a test can also be inherited, imported or made
// while the file loads. Where the cause is not certain it says what to check.
//
// It reads Python names as Unicode by itself (defsIn). test-titles.mjs reads ASCII names
// only, and is left so here: the preflight's verdicts and the test ranges rest on it.
//
// Importable: lostCause.

import { posix } from "node:path";
import { unoverlaidWhy } from "./import-red.mjs";
import { pythonDefIds } from "./test-titles.mjs";

// The most names, files or tests one message lists.
const LIST_MAX = 3;

/** The first of `items` joined by `word`, with a count of the rest. */
const listed = (items, word) => {
	const more = items.length - LIST_MAX;
	const shown = items.slice(0, LIST_MAX).join(` ${word} `);
	return more > 0 ? `${shown} (and ${more} more)` : shown;
};

const short = (sha) => sha.slice(0, 12);

/** `text` with each non-ASCII letter of a name written in ASCII, as Python compares names
    (NFKC), so that a `\w` reads it; plainNames is the inverse. */
const asciiNames = (text) =>
	text.replace(/[\p{ID_Continue}]+/gu, (name) =>
		name
			.normalize("NFKC")
			.replace(/[^\p{ASCII}]/gu, (c) => `_x${c.codePointAt(0).toString(16)}x_`),
	);
const plainNames = (text) =>
	text.replace(/_x([0-9a-f]{2,6})x_/g, (whole, hex) => {
		const code = Number.parseInt(hex, 16);
		return code > 127 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});

const CLASS = /^([ \t]*)class[ \t]+(\w+)[ \t]*(?:\(([^)]*)\))?[ \t]*:/gm;

/** The classes of an ASCII-named `source`: `{ name, bases, isTop }`, a base by its last
    name. */
const classesIn = (source) =>
	[...source.matchAll(CLASS)].map(([, indent, name, bases = ""]) => ({
		name,
		bases: bases
			.split(",")
			.map((base) => base.trim().split("[")[0].split(".").at(-1)),
		isTop: indent === "",
	}));

/** The top-level classes that inherit from `name`, one through another too. */
const heirsOf = (classes, name, seen = new Set([name])) =>
	classes.flatMap((one) => {
		if (!one.bases.includes(name) || seen.has(one.name)) return [];
		seen.add(one.name);
		const own = one.isTop ? [one.name] : [];
		return [...own, ...heirsOf(classes, one.name, seen)];
	});

/** True when pytest collects the class `name` as it comes: named `Test...`, or a
    unittest one. */
const isCollected = (classes, name) =>
	name.startsWith("Test") ||
	classes.some(
		(one) =>
			one.name === name && one.bases.some((base) => base.endsWith("TestCase")),
	);

/** The names pytest can know the function `fn` of `text` by (`names`): each definition's
    node id, and for one in a class pytest does not collect, that of each class that inherits
    it. `apart` are the ids in such a class that no other inherits, `defined` every
    definition's own id. */
const defsIn = (text, fn) => {
	const source = asciiNames(text);
	const classes = classesIn(source);
	const defined = pythonDefIds(source).filter(
		(id) => id.split("::").at(-1) === asciiNames(fn),
	);
	const known = defined.map((id) => {
		const parents = id.split("::").slice(0, -1);
		if (parents.every((name) => isCollected(classes, name)))
			return { id, names: [id] };
		const heirs = heirsOf(classes, parents.at(-1));
		const names = heirs
			.filter((name) => isCollected(classes, name))
			.map((name) => `${name}::${asciiNames(fn)}`);
		return { id, names };
	});
	const names = new Set(known.flatMap((one) => one.names));
	const apart = known.filter((one) => one.names.length === 0);
	return {
		defined: defined.map(plainNames),
		names: [...names].map(plainNames),
		apart: apart.map(({ id }) => plainNames(id)),
	};
};

const NO_DEFS = { defined: [], names: [], apart: [] };

/** defsIn of the file `path` at `rev`; none when that revision has no such file. */
const defsAt = ({ trees }, rev, path, fn) => {
	const files = rev === trees.commit ? trees.commitFiles : trees.baseFiles;
	return files.includes(path) ? defsIn(trees.textAt(rev, path), fn) : NO_DEFS;
};

/** A test's name without its case id, its function's alone, and whether it names a class. */
const nameParts = (name) => {
	const head = name.split("[")[0].normalize("NFKC");
	const fn = head.split("::").at(-1);
	return { head, fn, isCase: head.length < name.length, inClass: head !== fn };
};

/** What to do about a base whose own version of `path` ran, when the commit has `what`. */
const baseRan = ({ trees, from }, path, what) =>
	from === trees.base
		? `the copy kept the base's version of ${path}, and ${short(trees.commit)} has ${what}: see the diagnostic on that file`
		: `the base ${short(trees.base)} lacks ${what} and ${short(trees.commit)} has it, but the slice did not start from that base: give the commit it started from with --base`;

/** The changed helpers the copy left at their base version that the commit still has. */
const helpersLeft = ({ plan, trees }) =>
	plan.notOverlaid.filter((file) => trees.commitFiles.includes(file));

/** What a helper left at its base version says of a test `fn`: the commit defines it there
    and the base does not. Undefined when none does. */
const inHelper = (run, fn) => {
	const { base, commit } = run.trees;
	const file = helpersLeft(run).find(
		(path) =>
			defsAt(run, commit, path, fn).defined.length > 0 &&
			defsAt(run, base, path, fn).defined.length === 0,
	);
	return file === undefined
		? undefined
		: `${short(commit)} defines ${fn} in ${file}, which the copy left at its base version: ${unoverlaidWhy(file)}`;
};

/** What to check when no `def` of the test is found in its file. */
const notDefined = (run, path, fn) => {
	const helpers = helpersLeft(run);
	const fromHelper =
		helpers.length > 0
			? `; or, when it comes from another file, overlay that one with --support, since the copy left these at their base version: ${listed(helpers, "and")}`
			: "";
	return `no "def ${fn}" found in ${path} at ${short(run.trees.commit)}: check the name, or give the commit that adds the test with --commit${fromHelper}`;
};

/** The test's right name, when the file that ran has it under another one. */
const otherName = (path, { fn, inClass }, { names, apart }) => {
	const calls = listed(
		(names.length > 0 ? names : apart).map((id) => `--test ${path}::${id}`),
		"or",
	);
	if (names.length === 0)
		return `${path} has ${fn} only in a class that pytest collects when its settings (python_classes) say so: ${calls}`;
	if (!inClass) return `pytest needs the class in the name: ${calls}`;
	return names.every((id) => id === fn)
		? `${path} has ${fn} in no class: ${calls}`
		: `${path} has ${fn} under another name: ${calls}`;
};

/** Why pytest does not find a test that the file which ran has under this very name. */
const notCollected = (path, { head, isCase }, caseId) =>
	isCase
		? `${path} has ${head}, but pytest found no case ${caseId} of it: name the whole test, or a case as pytest --collect-only prints it`
		: `${path} has ${head}, but pytest did not collect it there: look for a condition around it, a class pytest does not collect (its name, or an __init__), or pytest's own settings`;

/** Why the test `name` is not in the file `path` that ran. */
const missingTest = (run, { path, name }) => {
	const { trees, plan } = run;
	const parts = nameParts(name);
	const { head, fn, inClass } = parts;
	const ranAt = plan.paths.includes(path) ? trees.commit : trees.base;
	const ran = defsAt(run, ranAt, path, fn);
	if ([...ran.names, ...ran.apart].includes(head))
		return notCollected(path, parts, name.slice(name.indexOf("[")));
	const isThere = ran.defined.length > 0;
	if (isThere && !inClass) return otherName(path, parts, ran);
	const helper = inHelper(run, fn);
	if (helper !== undefined) return helper;
	if (isThere) return otherName(path, parts, ran);
	return defsAt(run, trees.commit, path, fn).defined.length > 0
		? baseRan(run, path, fn)
		: notDefined(run, path, fn);
};

/** Where the commit has the test of a file that is not there: at the end of a longer path,
    or in a test file the slice changed (a renamed file). */
const otherFiles = (run, { path, name }) => {
	const { commit, commitFiles } = run.trees;
	const { fn } = nameParts(name);
	const deeper = commitFiles.filter((file) => file.endsWith(`/${path}`));
	const files = deeper.length > 0 ? deeper : run.plan.tests;
	return files.flatMap((file) => {
		const { names, apart } = defsAt(run, commit, file, fn);
		return [...names, ...apart].map((id) => `${file}::${id}`);
	});
};

/** Why the file `path` of a named test is not in the copy that ran. */
const missingFile = (run, test) => {
	const { commit, commitFiles } = run.trees;
	if (commitFiles.includes(test.path))
		return baseRan(run, test.path, "that file");
	const there = otherFiles(run, test);
	return there.length > 0
		? `${short(commit)} has no ${test.path}, but it has ${listed(there, "and")}: name it so`
		: `${short(commit)} has no ${test.path}: write the path from the repository's top folder, or from the folder the command runs in`;
};

// The file systems of Windows and macOS take a path in any case.
const FOLDS = process.platform === "win32" || process.platform === "darwin";
const folded = (text) => (FOLDS ? text.toLowerCase() : text);

/** `<path>::<name>` as two spellings of one test compare: `./` and `x/..` out of its path,
    the path's case folded where the file system does. */
const keyOf = (id) => {
	const [path, ...names] = id.split("::");
	return [folded(posix.normalize(path)), ...names].join("::");
};

/** `path` as git spells it at the commit, or at the base; as given when neither has it. */
const spelled = ({ commitFiles, baseFiles }, path) =>
	[...commitFiles, ...baseFiles].find(
		(file) => folded(file) === folded(path),
	) ?? path;

const CHECK_ALL =
	"check each --test against what pytest --collect-only prints on the commit";

/** Why the tests pytest did not find are not there: the first one's cause, with a count of
    the rest. `lost` are the ids it says are not found, from the copy's top; `noFile` the
    ones whose file is not there, as given. `run` is reprove-red.mjs's with `trees` (both
    revisions read) and `prefix`, its run folder from the copy's top. An id that is none of
    the named tests' (a console that cannot write a name changes it) gives no cause. */
export const lostCause = (run, { lost, noFile }) => {
	const lostKeys = new Set(lost.map(keyOf));
	const noFileKeys = new Set(noFile.map(keyOf));
	const isLost = (path, { name }) =>
		[name, name.split("[")[0]].some((n) =>
			lostKeys.has(keyOf(`${path}::${n}`)),
		);
	const told = run.named.flatMap((test) => {
		const at = posix.join(run.prefix, test.path);
		const placed = { path: spelled(run.trees, at), name: test.name };
		if (isLost(at, test)) return [() => missingTest(run, placed)];
		return noFileKeys.has(keyOf(`${test.path}::${test.name}`))
			? [() => missingFile(run, placed)]
			: [];
	});
	const [first] = told;
	if (first === undefined) return CHECK_ALL;
	const more = told.length - 1;
	return more > 0 ? `${first()} (and ${more} more not found)` : first();
};
