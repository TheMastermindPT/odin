// facts/sweep.mjs: the one-shot comparison behind `odin facts-sweep` (src/facts-sweep.ts).
// It takes every git-tracked pytest file under a folder (pytest's default file patterns,
// `test_*.py` and `*_test.py`), lists the tests in each the way the scanner places a named
// test (test-titles.mjs pythonDefIds) together with the tests only the adapter's facts
// hold, and compares them exactly as the shadow does (shadow.mjs compareFiles): one
// adapter call per interpreter, found the same way (facts/python-find.mjs, the
// `.odin/config.json` `facts.python` entry first), the same safety rules, the same lines. Only names pytest
// collects by default count: a function `test*`, in classes `Test*` if any.
//
// Read-only: it reads the working tree's files and writes nothing (the shadow log is
// never touched). A pytest setting that changes which files are tests (`testpaths`,
// `python_files`) is named, not read: Odin has no reader for it.
//
// Importable: sweepFacts, and for the JS/TS sweep (facts/js-sweep.mjs) differenceOf,
// trackedPaths, trackedFiles.

import { readFileSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { loadOdinConfig } from "../odin-config.mjs";
import { pathList } from "../repo-view.mjs";
import { pythonDefIds } from "../test-titles.mjs";
import { compareFiles } from "./shadow.mjs";

const TEST_FILE = /^(?:test_.*|.*_test)\.py$/;
const SETTINGS = ["pyproject.toml", "pytest.ini", "setup.cfg", "tox.ini"];
const SETTING = /^[ \t]*(testpaths|python_files)[ \t]*=/gm;

/** True for a node id pytest collects by default: `test*`, in `Test*` classes. */
const isPytestId = (id) => {
	const names = id.split("::");
	const fn = names.pop();
	return fn.startsWith("test") && names.every((c) => c.startsWith("Test"));
};

/** The test ids the adapter's facts of one file hold (none when it has no facts). */
const astIds = (facts) =>
	facts?.status === "ok"
		? facts.defs.map((def) => [...def.chain, def.name].join("::"))
		: [];

/** What the two engines disagree on in a disagreement line. */
export const differenceOf = ({ scanner, adapter }) => {
	const ast = adapter.value;
	if (!scanner.found) return "missing in scanner";
	if (!ast.found) return "missing in ast";
	const range = scanner.lines.join() !== ast.lines.join();
	const skip = scanner.skipped !== ast.skipped;
	if (range && skip) return "range and skip state";
	return range ? "range" : "skip state";
};

/** The diagnostics naming a pytest setting at `top` that this sweep does not read. */
const settingNotes = (top) =>
	SETTINGS.flatMap((file) => {
		let text;
		try {
			text = readFileSync(join(top, file), "utf-8");
		} catch {
			return [];
		}
		const keys = [...new Set([...text.matchAll(SETTING)].map((m) => m[1]))];
		return keys.length
			? [
					`${file} sets ${keys.join(", ")}: not read; facts-sweep uses the default pytest file patterns (test_*.py, *_test.py)`,
				]
			: [];
	});

/** The tracked paths under `folder` of the repository at `top`, root-relative. */
export const trackedPaths = (top, folder) => {
	const rel = relative(top, folder).split("\\").join("/");
	return pathList(top, [
		"-c",
		"core.quotepath=off",
		"ls-files",
		"-z",
		"--cached",
		"--",
		`:(literal)${rel === "" ? "." : rel}`,
	]);
};

/** The tracked files under `folder` of the repository at `top` whose name `isTest`
    accepts, read from disk: `{ files, unreadable }`, each unreadable one `{ path, why }`. */
export const trackedFiles = (top, folder, isTest) => {
	const paths = trackedPaths(top, folder).filter((path) =>
		isTest(posix.basename(path)),
	);
	const files = [];
	const unreadable = [];
	for (const path of paths) {
		try {
			files.push({ path, source: readFileSync(join(top, path), "utf-8") });
		} catch (error) {
			unreadable.push({ path, why: String(error?.code ?? error) });
		}
	}
	return { files, unreadable };
};

const titlesOf = (source) => {
	const scanned = pythonDefIds(source);
	return (facts) =>
		[...new Set([...scanned, ...astIds(facts)])].filter(isPytestId);
};

const venvOf = (entry) => ({
	venv: entry.venv,
	status: entry.status,
	python: entry.python ?? null,
	why: entry.why ?? null,
	calls: entry.calls,
	files: entry.files,
	tests: entry.tests,
	compared: entry.compared,
	agreed: entry.agreed,
});

const testsIn = (entries, status) =>
	entries.filter((e) => e.status === status).reduce((n, e) => n + e.tests, 0);

const filesIn = (entries, status) =>
	entries.filter((e) => e.status === status).reduce((n, e) => n + e.files, 0);

const reasonOf = (line) => ({
	path: line.path,
	test: line.test,
	why: line.adapter.why,
});

/** The broken lines as one entry per file, `{ path, tests, why }`: a file's facts are
    broken whole, so each of its tests is broken for the same reason. */
const brokenFiles = (lines) => {
	const byPath = new Map();
	for (const line of lines) {
		const at = byPath.get(line.path) ?? {
			path: line.path,
			tests: 0,
			why: line.adapter.why,
		};
		if (line.test !== null) at.tests++;
		byPath.set(line.path, at);
	}
	return [...byPath.values()];
};

/** The sweep of the repository at `top` under `folder` (default `top`): `{ summary,
    disagreements, unsure, broken, unreadable, notes, lines }`. `lines` are the shadow's
    log lines (disagreements carry `differs`), the summary last with the sweep's counts.
    `spawn` stands in for spawnSync in tests. Throws when git cannot list the files. */
export const sweepFacts = ({ top, folder = top, spawn }) => {
	const { files, unreadable } = trackedFiles(top, folder, (name) =>
		TEST_FILE.test(name),
	);
	const asked = files.map((f) => ({ ...f, titles: titlesOf(f.source) }));
	const configured = loadOdinConfig(top).facts.python;
	const logged = compareFiles(asked, {
		root: top,
		spawn,
		configured,
		crashLines: true,
	});
	const shadow = logged.pop();
	const lines = logged.map((l) =>
		l.kind === "disagreement" ? { ...l, differs: differenceOf(l) } : l,
	);
	const of = (kind) => lines.filter((l) => l.kind === kind);
	const broken = brokenFiles(of("broken"));
	const entries = shadow.venvs;
	const summary = {
		files: files.length,
		tests: entries.reduce((n, e) => n + e.tests, 0),
		compared: shadow.compared,
		agreed: shadow.agreed,
		disagreed: shadow.disagreed,
		unsure: shadow.unsure,
		broken_files: broken.length,
		broken_tests: broken.reduce((n, b) => n + b.tests, 0),
		unavailable_files: filesIn(entries, "unavailable"),
		unavailable_tests: testsIn(entries, "unavailable"),
		unreadable: unreadable.length,
		venvs: entries.map(venvOf),
	};
	return {
		summary,
		disagreements: of("disagreement").map((l) => ({
			path: l.path,
			test: l.test,
			differs: l.differs,
			scanner: l.scanner,
			ast: l.adapter.value,
		})),
		unsure: of("unsure").map(reasonOf),
		broken,
		unreadable,
		notes: settingNotes(top),
		lines: [...lines, { ...shadow, ...summary, venvs: shadow.venvs }],
	};
};
