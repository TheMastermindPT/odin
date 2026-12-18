// test-graph.mjs — which tests a change needs, for check-push.mjs.
//
// Vitest's own graph follows imports only. A test also reaches files it spawns (bin/odin),
// scans (readdirSync on skills/) or reads through a variable. module-paths.mjs resolves
// every such path from the syntax tree; a path it cannot resolve in full is an area, so
// unsure means selected. Reached modules are followed the same way: a spawned script
// counts with all it imports, spawns and reads.
//
// The narrowings, each taken because without them nearly every change ran over half the
// suite (about 190 of 372 files):
//   - N1: from src/cli.ts, a command's module counts only when the test's tests/ code
//     holds that command's name as a string. A test that names no command, or asks for
//     --help or --schema of a value, reaches them all. One that names commands and looks
//     them up in the whole `odin --help` does not run for another command's text.
//   - N2: `join(ROOT, rel)` with nothing known of `rel` counts for a file only when the
//     test's code, or a module it imports, spells the file's name or one of its folders;
//     for a path handed to readFile, a folder only as the start of a path ("docs/").
//   - N3: `cwd: ROOT` for a script this can follow is where it runs, not what it reads.
//   - N4: a path only tested for existence counts when a file is added or deleted.
//   - N5: the bare root inside a non-test module is a location it passes on, not a scan.
//   - N6: a path only compared with a text, or cut out of one, opens nothing.
// With N1 off this picks every test Vitest's own graph relates to a module.
//
// Importable: reachOf, reachReason, selectTests.

import { existsSync, readdirSync } from "node:fs";
import { join, posix } from "node:path";
import { EVERY_COMMAND, isTestCode, moduleFacts } from "./module-paths.mjs";

const TEST_FILE = /\.(?:test|spec)\.(?:mjs|ts)$/;
const CLI = "src/cli.ts";
const WHOLE_SCAN = "reads the repository";

/** The command names the module `file` declares, as `name: "<command>"`. */
const commandNames = (facts, file) =>
	[...(facts(file)?.text ?? "").matchAll(/\bname: "([a-z][a-z-]*)"/g)].map(
		(match) => match[1],
	);

/** The command modules src/cli.ts imports, as `{ file, names }`. */
const commandModules = (facts) =>
	(facts(CLI)?.imports ?? [])
		.map((file) => ({ file, names: commandNames(facts, file) }))
		.filter(({ names }) => names.length > 0);

/** N1: the command modules that a test with these strings never runs. */
function unnamedCommands(facts, strings) {
	if (strings.has(EVERY_COMMAND)) return new Set();
	const commands = commandModules(facts);
	const isNamed = ({ names }) => names.some((name) => strings.has(name));
	if (!commands.some(isNamed)) return new Set();
	return new Set(commands.filter((c) => !isNamed(c)).map((c) => c.file));
}

const isOneFile = ({ path, open, exists }) => path !== "" && !open && !exists;
/** True when a use stands for a folder or an open path, or is an existence check. */
const isArea = ({ path, open, exists }) =>
	open || exists || !posix.basename(path).includes(".");

/** Adds to `files` (a Map from a file to the module that reaches it) all that its
    modules reach, following those `isFollowed` accepts; `skipped` is N1's. */
function follow(facts, files, isFollowed, skipped = new Set()) {
	for (const file of files.keys()) {
		const known = isFollowed(file) ? facts(file) : null;
		if (!known) continue;
		const named = known.uses.filter(isOneFile).map((use) => use.path);
		const isSkipped = (to) => file === CLI && skipped.has(to);
		for (const to of [...known.imports, ...named])
			if (!files.has(to) && !isSkipped(to)) files.set(to, file);
	}
}

/** The words the strings of `files` hold. */
const wordsOf = (facts, files) =>
	new Set(files.flatMap((file) => [...(facts(file)?.strings ?? [])]));

/** The areas the module `file` uses, but for N5. */
const areasOf = (facts, file) =>
	(facts(file)?.uses ?? [])
		.filter(isArea)
		.filter((use) => use.path !== "" || isTestCode(file))
		.map((use) => ({ ...use, by: file }));

const REPO_PATH = /^[\w.-]+(?:\/[\w.-]+)+$/;
/** The modules the test code `files` names by path while it also runs a path nothing is
    known of: `spawnSync(node, [join(ROOT, script)])` runs one of those it names. */
function namedScripts(facts, files) {
	const runsUnknown = ({ path, open, tail, isFile, exists }) =>
		open && path === "" && !tail && !isFile && !exists;
	const runs = files.some((file) => facts(file)?.uses.some(runsUnknown));
	if (!runs) return [];
	return [...wordsOf(facts, files)].filter(
		(word) => REPO_PATH.test(word) && facts(word) !== null,
	);
}

/** What `test` reaches: `files`, a Map from a file to the module that reaches it;
    `areas`, the uses that stand for more than a file, each with that module as `by`;
    `strings`, the words its tests/ code holds; `spelled`, those plus the words of the
    modules that code reaches directly. */
export function reachOf(facts, test) {
	const files = new Map([[test, test]]);
	// Test code first: the commands it names decide what cli.ts brings in.
	follow(facts, files, isTestCode);
	const direct = [...files.keys()];
	const testCode = direct.filter(isTestCode);
	const strings = wordsOf(facts, testCode);
	for (const script of namedScripts(facts, testCode))
		if (!files.has(script)) files.set(script, test);
	follow(facts, files, () => true, unnamedCommands(facts, strings));
	return {
		files,
		areas: [...files.keys()].flatMap((file) => areasOf(facts, file)),
		strings,
		spelled: wordsOf(facts, direct),
	};
}

/** N2: true when a word spells the name of `path`, or one of its folders: alone, or, when
    the use reads a file (`isFile`), only as the start of a path. */
const isSpelled = (spelled, path, isFile) => {
	const name = posix.basename(path);
	const folders = path
		.split("/")
		.slice(0, -1)
		.map((_part, index, parts) => parts.slice(0, index + 1).join("/"));
	const spells = (word, folder) =>
		(word === folder && !isFile) || word.endsWith(`${folder}/`);
	return [...spelled].some(
		(word) =>
			word.includes(name) || folders.some((folder) => spells(word, folder)),
	);
};

const isInside = (path, area) =>
	area === "" || path === area || path.startsWith(`${area}/`);

/** True when the area `use` holds the changed file. */
const holds = (use, change, spelled) => {
	const { path } = change;
	const isEdit = !(change.added || change.deleted);
	if (use.exists && isEdit) return false;
	if (!isInside(path, use.path)) return false;
	if (!path.endsWith(use.tail ?? "")) return false;
	const isUnknown = use.open && use.path === "" && !use.tail;
	return !isUnknown || isSpelled(spelled, path, use.isFile);
};

/** Why the areas of a test hold `change`, or null. The narrowest area speaks first, so a
    whole-repository scan is the reason only when it is the only one. */
function areaReason({ areas, spelled }, change) {
	const held = areas.filter((use) => holds(use, change, spelled));
	const { path } = change;
	const folder = held.find((use) => use.path !== "");
	if (folder) {
		const name = folder.path === path ? path : `${folder.path}/`;
		return `reads ${name} (from ${folder.by})`;
	}
	const open = held.find((use) => use.open);
	if (open) return `reads ${path} through a variable (from ${open.by})`;
	return held.length > 0 ? `${WHOLE_SCAN} (from ${held[0].by})` : null;
}

/** The reason a test that names the changed path, or a fixture's folder, runs for it. A
    root file has only its name, which many tests give to a file of their own: what
    really reads it is traced. */
function nameReason(strings, path) {
	if (!path.includes("/")) return null;
	const folder = /^tests\/(fixtures\/[^/]+)\//.exec(path)?.[1];
	const named = folder ?? path;
	return [...strings].some((word) => word.includes(named))
		? `names ${named}`
		: null;
}

/** Why a test with this `reach` runs for `change` (`{ path, added, deleted }`), or null. */
export function reachReason(reach, change) {
	const { path } = change;
	const by = reach.files.get(path);
	if (by) return `reaches ${path} (from ${by})`;
	return areaReason(reach, change) ?? nameReason(reach.strings, path);
}

/** Every test file under `cwd`/tests, sorted. */
function testFiles(cwd) {
	const dir = join(cwd, "tests");
	if (!existsSync(dir)) return [];
	return readdirSync(dir, { recursive: true })
		.map((entry) => `tests/${String(entry).replaceAll("\\", "/")}`)
		.filter((file) => TEST_FILE.test(file) && !file.includes("/node_modules/"))
		.sort();
}

/** What picked each changed file, from `reasons` (one list per test, in the order of
    `changed`): how many `tests` run for it, and how many more are only `scans` of the
    whole repository, which say little about that file. */
const coverageOf = (changed, reasons) =>
	changed.map(({ path }, index) => {
		const given = reasons.map((list) => list[index]).filter(Boolean);
		const scans = given.filter((why) => why.startsWith(WHOLE_SCAN)).length;
		return { path, tests: given.length - scans, scans };
	});

/** How far the test `file` is from the change: 0 it changed itself; 1 its own code, not a
    helper's, imports, spawns or reads a changed file or names one of the changed
    `commands`; 2 anything further. */
function distanceOf(facts, file, { reach, changed, commands }) {
	if (changed.some(({ path }) => path === file)) return 0;
	const own = facts(file)?.strings ?? new Set();
	const isClose =
		changed.some(({ path }) => reach.files.get(path) === file) ||
		commands.some((name) => own.has(name));
	return isClose ? 1 : 2;
}

/** The names of the commands whose own module changed. */
const changedCommands = (facts, changed) =>
	commandModules(facts)
		.filter(({ file }) => changed.some(({ path }) => path === file))
		.flatMap(({ names }) => names);

/** The tests to run at `cwd` for `changed` (`{ path, added, deleted }` each): `picks`,
    `{ file, reasons }` with one reason per changed file, the closest to the change first
    (then by name), and `coverage`, one `{ path, tests, scans }` per changed file. */
export function selectTests(changed, cwd) {
	const facts = moduleFacts(cwd);
	const commands = changedCommands(facts, changed);
	const tests = testFiles(cwd).map((file) => {
		const reach = reachOf(facts, file);
		const reasons = changed.map((change) =>
			change.path === file ? "changed test file" : reachReason(reach, change),
		);
		const distance = distanceOf(facts, file, { reach, changed, commands });
		return { file, reasons, distance };
	});
	const picks = tests
		.toSorted((a, b) => a.distance - b.distance)
		.map(({ file, reasons }) => ({
			file,
			reasons: [...new Set(reasons.filter(Boolean))],
		}))
		.filter((pick) => pick.reasons.length > 0);
	const allReasons = tests.map((test) => test.reasons);
	return { picks, coverage: coverageOf(changed, allReasons) };
}
