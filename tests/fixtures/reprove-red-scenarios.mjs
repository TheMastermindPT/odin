// tests/fixtures/reprove-red-scenarios.mjs — one throwaway repository per reprove-red
// outcome, shared by the structured-result test and the `odin reprove-red` tests. Each
// scenario returns `{ repo, args }`: the reprove-red arguments that reach that outcome
// with the recorder (reprove-red-harness.mjs) standing in for the runner, so no real
// pytest or vitest is needed: the recorder copies a prepared JUnit report and exits with
// the code a real runner would.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	commitAll,
	NODE,
	newRepo,
	put,
	RECORDER,
	tempDir,
} from "./reprove-red-harness.mjs";

export const JS_TEST = "tests/a.test.mjs";
export const JS_ID = `${JS_TEST}::b1 adds`;
export const PY_X = "tests/test_x.py::test_b1_x";
export const PY_Y = "tests/test_y.py::test_b2_y";
export const PW_X = "e2e/x.spec.ts::b1 x";
export const PW_Y = "e2e/y.spec.ts::b2 y";

/** A JUnit report holding `cases` (testcase elements). */
export const junit = (cases) =>
	`<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="t">${cases}</testsuite></testsuites>`;
export const jsCase = (name, body = "") =>
	`<testcase classname="${JS_TEST}" name="${name}">${body}</testcase>`;
export const FAILURE = '<failure message="expected 5, got 0">trace</failure>';

/** The JS report that puts the named test `b1 adds` in each bucket. */
const JS_REPORTS = {
	failed: jsCase("b1 adds", FAILURE),
	passed: jsCase("b1 adds"),
	skipped: jsCase("b1 adds", "<skipped/>"),
	mixed: jsCase("b1 adds", FAILURE) + jsCase("b1 adds"),
	"not-found": jsCase("b9 other", FAILURE),
	"failed-to-load": jsCase(JS_TEST, '<failure message="SyntaxError: bad"/>'),
};

/** pytest's report when test modules fail to collect: one error record each. */
export const collectionReport = (modules, error) =>
	junit(
		modules
			.map(
				(module) =>
					`<testcase classname="" name="${module}"><error message="collection failure">ImportError while importing test module.\nE   ${error}</error></testcase>`,
			)
			.join(""),
	);

/** pytest's log when a conftest fails to import (exit 4, no report). */
const conftestLog = (error) =>
	[
		"ImportError while loading conftest '/scratch/tests/conftest.py'.",
		"tests/conftest.py:1: in <module>",
		"    from tools.x import foo",
		`E   ${error}`,
		"",
	].join("\n");

export const MISSING_TOOLS = "ModuleNotFoundError: No module named 'tools'";

/** Every named test of the scenarios passing, as the runner reports it on the commit. */
const GREEN_REPORT = junit(
	[
		jsCase("b1 adds"),
		'<testcase classname="tests.test_x" name="test_b1_x"/>',
		'<testcase classname="tests.test_y" name="test_b2_y"/>',
		'<testcase classname="e2e/x.spec.ts" name="b1 x"/>',
		'<testcase classname="e2e/y.spec.ts" name="b2 y"/>',
	].join(""),
);

/** A repository with the recorder at its base and a slice commit adding `slice` files, on
    which the runner writes the report `green`: every test passes. */
const sliceRepo = (slice, green = GREEN_REPORT) => {
	const repo = newRepo();
	put(repo, "rec.mjs", RECORDER);
	put(repo, "README.md", "base\n");
	commitAll(repo, "base");
	for (const [path, text] of Object.entries(slice)) put(repo, path, text);
	put(repo, "slice-green.xml", green);
	return { repo, commit: commitAll(repo, "slice") };
};

/** A file holding `text` in a fresh temp folder; its path. */
const tempFile = (name, text) => {
	const path = join(tempDir(), name);
	writeFileSync(path, text);
	return path;
};

/** The recorder command: copy `report` (when given) as the runner's, `{cwd}` in it
    filled in with the run folder when `fill`, print `log` (when given), exit `code`. */
const recorder = (repo, { code, report, log, fill = false }) => [
	"--",
	NODE,
	join(repo, "rec.mjs"),
	"--junitxml={report}",
	"{tests}",
	...(report === undefined
		? []
		: [fill ? "--fill-copy" : "--copy", tempFile("report.xml", report)]),
	...(log === undefined ? [] : ["--print", tempFile("pytest.log", log)]),
	"--code",
	String(code),
];

export const JS_SLICE = {
	"src/sum.mjs": "export const sum = (a, b) => a + b;\n",
	[JS_TEST]: 'it("b1 adds", () => {});\n',
};

/** A JS slice whose named test lands in `bucket`, the whole run exiting `code`. */
export const jsBucket = (bucket, code = 1) => {
	const { repo, commit } = sliceRepo(JS_SLICE);
	const report = junit(JS_REPORTS[bucket]);
	return {
		repo,
		args: [
			"--commit",
			commit,
			"--test",
			JS_ID,
			...recorder(repo, { code, report }),
		],
	};
};

/** A JS slice run whole (no `--test`), the runner exiting `code`. */
export const jsWhole = (code) => {
	const { repo, commit } = sliceRepo(JS_SLICE);
	return { repo, args: ["--commit", commit, ...recorder(repo, { code })] };
};

/** A JS slice run whole (no `--test`), the runner writing `report` and exiting 1. */
export const jsWholeReport = (report) => {
	const { repo, commit } = sliceRepo(JS_SLICE);
	return {
		repo,
		args: ["--commit", commit, ...recorder(repo, { code: 1, report })],
	};
};

/** The JUnit load record of `tests/a.test.mjs` failing to parse (odin#1). */
export const JS_SYNTAX_LOAD = JS_REPORTS["failed-to-load"];

/** A JS slice naming a test whose runner exits 1 and writes no report. */
export const jsReportMissing = () => {
	const { repo, commit } = sliceRepo(JS_SLICE);
	return {
		repo,
		args: ["--commit", commit, "--test", JS_ID, ...recorder(repo, { code: 1 })],
	};
};

/** vitest's load failure for a test importing `../src/sum.mjs`, which the base lacks,
    the run folder (`{cwd}`, filled in by the recorder's `--fill-copy`) naming the test. */
const JS_MISSING_IMPORT_TEXT =
	"Error: Failed to load url ../src/sum.mjs (resolved id: ../src/sum.mjs) in {cwd}/tests/a.test.mjs. Does the file exist?";
/** That load failure as the run reports it, whatever the run folder. */
export const JS_MISSING_IMPORT =
	/^Error: Failed to load url \.\.\/src\/sum\.mjs \(resolved id: \.\.\/src\/sum\.mjs\) in .+[\\/]tests\/a\.test\.mjs\. Does the file exist\?$/;

/** A JS slice adding `src/sum.mjs` and a test importing it: at the base the test file
    cannot load, so the runner writes only its file-level load record and exits 1. */
export const jsImportsSliceModule = () => {
	const { repo, commit } = sliceRepo({
		"src/sum.mjs": "export const sum = (a, b) => a + b;\n",
		[JS_TEST]:
			'import { sum } from "../src/sum.mjs";\nit("b1 adds", () => sum(1, 2));\n',
	});
	const report = junit(
		jsCase(
			JS_TEST,
			`<failure message="${JS_MISSING_IMPORT_TEXT}">trace</failure>`,
		),
	);
	return {
		repo,
		args: [
			"--commit",
			commit,
			"--test",
			JS_ID,
			...recorder(repo, { code: 1, report, fill: true }),
		],
	};
};

/** A slice that changes no test: `result: no-tests` before any run. */
export const noTests = () => {
	const { repo, commit } = sliceRepo({
		"src/sum.mjs": "export const x = 1;\n",
	});
	return { repo, args: ["--commit", commit, ...recorder(repo, { code: 0 })] };
};

export const PY_SLICE = {
	"tools/x.py": "foo = 1\n",
	"tests/test_x.py":
		"from tools.x import foo\n\ndef test_b1_x():\n    assert foo\n",
	"tests/test_y.py": "def test_b2_y():\n    assert False\n",
};

/** A Python slice naming `names`, pytest's stand-in exiting `code` with `report`/`log`. */
const pySlice = (names, run) => {
	const { repo, commit } = sliceRepo(PY_SLICE);
	const tests = names.flatMap((id) => ["--test", id]);
	return { repo, args: ["--commit", commit, ...tests, ...recorder(repo, run)] };
};

/** pytest stopped while collecting test_x, an import of what the slice adds: every
    named test is test_x's, so each reads `failed-import`. */
export const pyImportRed = () =>
	pySlice([PY_X], {
		code: 2,
		report: collectionReport(["tests.test_x"], MISSING_TOOLS),
	});

/** A conftest importing what the slice adds stopped pytest (exit 4, no report). */
export const pyConftestRed = () =>
	pySlice([PY_X], { code: 4, log: conftestLog(MISSING_TOOLS) });

/** A Python call that names several tests, which is refused before anything runs. */
export const pySeveral = (names = [PY_X, PY_Y]) =>
	pySlice(names, { code: 1, report: junit("") });

/** A Playwright JSON report of a run that stopped on `errors` before any test. */
export const stoppedReport = (...errors) =>
	JSON.stringify({ config: { rootDir: "{cwd/}" }, suites: [], errors });

/** Playwright stopped on x.spec.ts (an import of what the slice adds), so y.spec.ts never
    ran: the first reads `failed-import`, the second `unavailable`. Given only y.spec.ts, it
    runs that: exit `code` with the report `text`, or none when undefined (odin#69). */
export const pwApart = (code, text) => {
	const { repo, commit } = sliceRepo({
		"tools/x.ts": "export const foo = 1;\n",
		"e2e/x.spec.ts": 'import "../tools/x";\ntest("b1 x", () => {});\n',
		"e2e/y.spec.ts": 'test("b2 y", () => {});\n',
	});
	const report = stoppedReport({
		message:
			"Error: Cannot find module '../tools/x'\nRequire stack:\n- {cwd/}/e2e/x.spec.ts",
		location: { file: "{cwd/}/e2e/x.spec.ts", line: 1, column: 1 },
	});
	const apart =
		text === undefined
			? join(tempDir(), "absent.report")
			: tempFile("apart.report", text);
	return {
		repo,
		args: [
			"--commit",
			commit,
			...[PW_X, PW_Y].flatMap((id) => ["--test", id]),
			...recorder(repo, { code: 1, report, fill: true }),
			"--apart",
			"x.spec.ts",
			apart,
			String(code),
		],
	};
};
/** The report of y.spec.ts run alone. */
export const pwCase = (body = "") =>
	junit(`<testcase classname="e2e/y.spec.ts" name="b2 y">${body}</testcase>`);

/** pytest stopped while collecting test_x (the slice's import), a file the command names
    itself, and test_y, the named test, never ran: `unavailable` under `red (import)`. */
export const pyUncertain = () =>
	pySlice([PY_Y], {
		code: 2,
		report: collectionReport(["tests.test_x"], MISSING_TOOLS),
	});

/** The Python slice run whole (no `--test`), red at the base; on the commit pytest ends
    with exit 0 and reports the ids `passed`, or leaves a report nobody can read (null). */
export const pyWhole = (passed) => {
	const cases = (passed ?? []).map((id) => {
		const [path, name] = id.split("::");
		const module = path.slice(0, -".py".length).replaceAll("/", ".");
		return `<testcase classname="${module}" name="${name}"/>`;
	});
	const { repo, commit } = sliceRepo(
		PY_SLICE,
		passed === null ? "" : junit(cases.join("")),
	);
	const run = {
		code: 2,
		report: collectionReport(["tests.test_x"], MISSING_TOOLS),
	};
	return { repo, args: ["--commit", commit, ...recorder(repo, run)] };
};

/** pyUncertain on a slice that also adds the support file `tests/helpers.py`, which the
    call overlays with `--support` (odin#6). */
export const pyUncertainSupport = () => {
	const { repo, commit } = sliceRepo({
		...PY_SLICE,
		"tests/helpers.py": "stub = 1\n",
	});
	return {
		repo,
		args: [
			"--commit",
			commit,
			"--test",
			PY_Y,
			"--support",
			"tests/helpers.py",
			...recorder(repo, {
				code: 2,
				report: collectionReport(["tests.test_x"], MISSING_TOOLS),
			}),
		],
	};
};

/** pytest's internal error (exit 3): a broken run line. */
export const pyInternalError = () =>
	pySlice([PY_X], { code: 3, report: junit("") });

/** A refactor pin's call on a slice that changes `src/` only: the named test is committed
    at the base and the slice never touches it; the runner exits `code` with `report`. */
const untouchedPin = (files, id, run) => {
	const repo = newRepo();
	put(repo, "rec.mjs", RECORDER);
	for (const [path, text] of Object.entries(files)) put(repo, path, text);
	commitAll(repo, "base");
	put(repo, "src/sum.mjs", "export const sum = (a, b) => b + a;\n");
	const commit = commitAll(repo, "refactor");
	return {
		repo,
		args: [
			"--expect",
			"green",
			"--commit",
			commit,
			"--test",
			id,
			...recorder(repo, run),
		],
	};
};

/** A JS refactor pin the slice never touched, its test passing at the base. */
export const jsUntouchedPin = () =>
	untouchedPin(JS_SLICE, JS_ID, {
		code: 0,
		report: junit(JS_REPORTS.passed),
	});

/** A Python refactor pin the slice never touched, its test passing at the base. */
export const pyUntouchedPin = () =>
	untouchedPin(
		{ "tests/test_y.py": "def test_b2_y():\n    assert True\n" },
		PY_Y,
		{
			code: 0,
			report: junit(
				'<testcase classname="tests.test_y" name="test_b2_y" file="tests/test_y.py"></testcase>',
			),
		},
	);

/** A call naming a revision the repository lacks. */
export const unknownRevision = () => {
	const { repo } = sliceRepo(JS_SLICE);
	return {
		repo,
		args: ["--commit", "no-such-rev", ...recorder(repo, { code: 1 })],
	};
};

/** A call with an option reprove-red does not know. */
export const unknownOption = () => {
	const { repo, commit } = sliceRepo(JS_SLICE);
	return {
		repo,
		args: ["--commit", commit, "--bogus", "1", ...recorder(repo, { code: 1 })],
	};
};
