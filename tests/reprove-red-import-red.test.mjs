// tests/reprove-red-import-red.test.mjs — a Python run that pytest stops while loading
// (issue draft 20261123-231126-941be8d9): an import of what the slice adds is
// `result: red (import)` with `failed-import` named tests; any other load failure stays
// broken. The recorder stands in for pytest, printing pytest's own load-failure text.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	importErrorOf,
	judgeLoadErrors,
	sliceAddition,
} from "../skills/_shared/import-red.mjs";
import {
	cleanup,
	commitAll,
	lastLine,
	NODE,
	newRepo,
	put,
	RECORDER,
	runHelper,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";

afterEach(cleanup);

const TEST_ID = "tests/test_x.py::test_b1_x";

/** pytest's log when a conftest fails to import (exit 4). */
const conftestLog = (error) =>
	[
		"ImportError while loading conftest 'C:\\scratch\\tests\\conftest.py'.",
		"tests\\conftest.py:1: in <module>",
		"    from tools.x import foo",
		`E   ${error}`,
		"",
	].join("\r\n");

/** pytest's report when test modules fail to collect (exit 2): one error record each. */
const collectionReport = (errors) =>
	`<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="${errors.length}">${errors
		.map(
			([module, error]) =>
				`<testcase classname="" name="${module}"><error message="collection failure">ImportError while importing test module.\ntests\\x.py:1: in &lt;module&gt;\nE   ${error}</error></testcase>`,
		)
		.join("")}</testsuite></testsuites>`;

/** A repository with the recorder (and `base` files) at its base and a slice commit
    adding `slice` files beside the named test and a conftest. */
const sliceOf = ({ base = {}, slice = {} }) => {
	const repo = newRepo();
	put(repo, "rec.mjs", RECORDER);
	for (const [path, text] of Object.entries(base)) put(repo, path, text);
	commitAll(repo, "base");
	put(repo, "tests/conftest.py", "from tools.x import foo\n");
	put(repo, "tests/test_x.py", "def test_b1_x():\n    assert True\n");
	for (const [path, text] of Object.entries(slice)) put(repo, path, text);
	return { repo, commit: commitAll(repo, "slice") };
};

/** The helper on the slice, naming the test, with the recorder printing `log` and
    copying `report` (when given) as pytest's, exiting `code`. */
const run = ({ repo, commit }, { code, log = "", report }) => {
	const dir = tempDir();
	const logFile = join(dir, "pytest.log");
	writeFileSync(logFile, log);
	const copy = [];
	if (report !== undefined) {
		const reportFile = join(dir, "report.xml");
		writeFileSync(reportFile, report);
		copy.push("--copy", reportFile);
	}
	return runHelper(
		[
			"--commit",
			commit,
			"--test",
			TEST_ID,
			"--",
			NODE,
			join(repo, "rec.mjs"),
			"--junitxml={report}",
			"--print",
			logFile,
			...copy,
			"--code",
			String(code),
		],
		repo,
	);
};

const linesOf = (result, prefix) =>
	result.lines.filter((line) => line.startsWith(prefix));

describe("reprove-red when pytest stops loading", () => {
	it(
		"a conftest importing a module the slice adds is red (import), its tests failed-import",
		() => {
			const s = sliceOf({ slice: { "tools/x.py": "foo = 1\n" } });
			const error = "ModuleNotFoundError: No module named 'tools'";
			const result = run(s, { code: 4, log: conftestLog(error) });
			expect.soft(result.stderr).toBe("");
			expect
				.soft(linesOf(result, "load-error: "))
				.toEqual([`load-error: ${error} (the slice adds tools/x.py)`]);
			expect
				.soft(linesOf(result, "test-result: "))
				.toEqual([`test-result: failed-import ${TEST_ID}`]);
			expect
				.soft(linesOf(result, "reason: "))
				.toEqual([`reason: ${TEST_ID}: ${error}`]);
			expect.soft(lastLine(result.lines)).toBe("result: red (import)");
		},
		TEST_TIMEOUT,
	);

	it(
		"a conftest missing a dependency the slice does not add stays broken",
		() => {
			const s = sliceOf({ slice: { "tools/x.py": "foo = 1\n" } });
			const error = "ModuleNotFoundError: No module named 'numpy'";
			const result = run(s, { code: 4, log: conftestLog(error) });
			expect
				.soft(linesOf(result, "load-error: "))
				.toEqual([
					`load-error: ${error} (not an import of something the slice adds)`,
				]);
			expect
				.soft(linesOf(result, "test-result: "))
				.toEqual([`test-result: unavailable ${TEST_ID}`]);
			expect
				.soft(lastLine(result.lines))
				.toBe(
					`result: broken: exit 4 (pytest: a file did not load): ImportError while loading conftest 'C:\\scratch\\tests\\conftest.py'.; ${error} (not an import of something the slice adds)`,
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"a module the base already has is not the slice's, so its import error stays broken",
		() => {
			const s = sliceOf({ base: { "tools/x.py": "foo = 1\n" } });
			const result = run(s, {
				code: 4,
				log: conftestLog("ModuleNotFoundError: No module named 'tools'"),
			});
			expect
				.soft(lastLine(result.lines))
				.toBe(
					"result: broken: exit 4 (pytest: a file did not load): ImportError while loading conftest 'C:\\scratch\\tests\\conftest.py'.; ModuleNotFoundError: No module named 'tools' (not an import of something the slice adds)",
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"an exit 4 that is no conftest failure stays a usage error, with no load-error line",
		() => {
			const s = sliceOf({ slice: { "tools/x.py": "foo = 1\n" } });
			const result = run(s, {
				code: 4,
				log: "ERROR: usage: pytest [options]\nE   ModuleNotFoundError: No module named 'tools'\n",
			});
			expect.soft(linesOf(result, "load-error: ")).toEqual([]);
			expect
				.soft(lastLine(result.lines))
				.toBe(
					"result: broken: exit 4 (pytest: usage error): ERROR: usage: pytest [options]",
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"a test module importing a name the slice adds to a base module is red (import)",
		() => {
			const s = sliceOf({
				base: { "tools/__init__.py": "", "tools/x.py": "foo = 1\n" },
				slice: { "tools/x.py": "foo = 1\nbar = 2\n" },
			});
			const error =
				"ImportError: cannot import name 'bar' from 'tools.x' (C:\\scratch\\tools\\x.py)";
			const result = run(s, {
				code: 2,
				report: collectionReport([["tests.test_x", error]]),
			});
			expect
				.soft(linesOf(result, "load-error: "))
				.toEqual([
					"load-error: ImportError: cannot import name 'bar' from 'tools.x' (the slice adds bar in tools/x.py)",
				]);
			expect
				.soft(linesOf(result, "test-result: "))
				.toEqual([`test-result: failed-import ${TEST_ID}`]);
			expect.soft(lastLine(result.lines)).toBe("result: red (import)");
		},
		TEST_TIMEOUT,
	);

	it(
		"a name the base module already has is not the slice's, so it stays broken",
		() => {
			const s = sliceOf({
				base: { "tools/x.py": "foo = 1\nbar = 0\n" },
				slice: { "tools/x.py": "foo = 1\nbar = 2\n" },
			});
			const result = run(s, {
				code: 2,
				report: collectionReport([
					[
						"tests.test_x",
						"ImportError: cannot import name 'bar' from 'tools.x'",
					],
				]),
			});
			expect
				.soft(linesOf(result, "test-result: "))
				.toEqual([`test-result: failed-to-load ${TEST_ID}`]);
			expect
				.soft(lastLine(result.lines))
				.toBe(
					"result: broken: exit 2 (pytest: collection error or interrupted): ImportError: cannot import name 'bar' from 'tools.x' (not an import of something the slice adds)",
				);
		},
		TEST_TIMEOUT,
	);

	it(
		"one load failure that is not the slice's import keeps the whole run broken",
		() => {
			const s = sliceOf({ slice: { "tools/x.py": "foo = 1\n" } });
			const result = run(s, {
				code: 2,
				report: collectionReport([
					["tests.test_x", "ModuleNotFoundError: No module named 'tools'"],
					["tests.test_y", "SyntaxError: invalid syntax"],
				]),
			});
			expect
				.soft(linesOf(result, "load-error: "))
				.toEqual([
					"load-error: ModuleNotFoundError: No module named 'tools' (the slice adds tools/x.py)",
					"load-error: SyntaxError: invalid syntax (not an import of something the slice adds)",
				]);
			expect
				.soft(linesOf(result, "test-result: "))
				.toEqual([`test-result: failed-to-load ${TEST_ID}`]);
			expect
				.soft(lastLine(result.lines))
				.toBe(
					"result: broken: exit 2 (pytest: collection error or interrupted): SyntaxError: invalid syntax (not an import of something the slice adds)",
				);
		},
		TEST_TIMEOUT,
	);
});

// Issue #4: a test named by node id whose module fails to
// import makes pytest exit 4 ("found no collectors"), yet it still writes the collection
// error to the report, as for exit 2. A module the slice adds (here in a src layout) is
// the slice's import red, not broken.
describe("reprove-red when a named test's module fails to collect (exit 4)", () => {
	const noCollectors = `ERROR: found no collectors for C:\\scratch\\${TEST_ID}\r\n`;

	it(
		"reads the report's collection error: a src-layout package the slice adds is red (import)",
		() => {
			const s = sliceOf({ slice: { "src/pkg/sub.py": "x = 1\n" } });
			const error = "ModuleNotFoundError: No module named 'pkg'";
			const result = run(s, {
				code: 4,
				log: noCollectors,
				report: collectionReport([["tests.test_x", error]]),
			});
			expect.soft(result.stderr).toBe("");
			expect
				.soft(linesOf(result, "load-error: "))
				.toEqual([`load-error: ${error} (the slice adds src/pkg/sub.py)`]);
			expect
				.soft(linesOf(result, "test-result: "))
				.toEqual([`test-result: failed-import ${TEST_ID}`]);
			expect.soft(lastLine(result.lines)).toBe("result: red (import)");
		},
		TEST_TIMEOUT,
	);

	it(
		"keeps a missing dependency the slice does not add broken",
		() => {
			const s = sliceOf({ slice: { "src/pkg/sub.py": "x = 1\n" } });
			const error = "ModuleNotFoundError: No module named 'numpy'";
			const result = run(s, {
				code: 4,
				log: noCollectors,
				report: collectionReport([["tests.test_x", error]]),
			});
			expect
				.soft(linesOf(result, "load-error: "))
				.toEqual([
					`load-error: ${error} (not an import of something the slice adds)`,
				]);
			expect
				.soft(lastLine(result.lines))
				.toBe(
					`result: broken: exit 4 (pytest: a file did not load): ${noCollectors.trim()}; ${error} (not an import of something the slice adds)`,
				);
		},
		TEST_TIMEOUT,
	);
});

describe("issue #11: un-overlaid Python test-support files are not red (import)", () => {
	const treesOf = ({ base = {}, commit = {}, notOverlaid } = {}) => ({
		base: "base",
		commit: "commit",
		baseFiles: Object.keys(base),
		commitFiles: Object.keys(commit),
		textAt: (rev, path) => (rev === "base" ? base[path] : commit[path]),
		...(notOverlaid === undefined ? {} : { notOverlaid }),
	});

	it("ignores a newly added support module in notOverlaid and points to --support", () => {
		const errorText = "ModuleNotFoundError: No module named 'tests.helpers'";
		const trees = treesOf({
			base: { "tests/__init__.py": "" },
			commit: {
				"tests/__init__.py": "",
				"tests/helpers.py": "def new_stub():\n    return 2\n",
			},
			notOverlaid: ["tests/helpers.py"],
		});
		expect(sliceAddition(importErrorOf(errorText), trees)).toBeUndefined();
		expect(judgeLoadErrors([errorText], trees)).toEqual({
			red: false,
			lines: [
				`load-error: ${errorText} (un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py)`,
			],
		});
	});

	it("ignores a newly added symbol in an existing support file in notOverlaid and points to --support", () => {
		const reason =
			"ImportError: cannot import name 'new_stub' from 'tests.helpers' (C:\\scratch\\tests\\helpers.py)";
		const shortMessage =
			"ImportError: cannot import name 'new_stub' from 'tests.helpers'";
		const trees = treesOf({
			base: {
				"tests/__init__.py": "",
				"tests/helpers.py": "def old():\n    return 0\n",
			},
			commit: {
				"tests/__init__.py": "",
				"tests/helpers.py":
					"def old():\n    return 0\n\n\ndef new_stub():\n    return 2\n",
			},
			notOverlaid: ["tests/helpers.py"],
		});
		expect(sliceAddition(importErrorOf(reason), trees)).toBeUndefined();
		expect(judgeLoadErrors([reason], trees)).toEqual({
			red: false,
			lines: [
				`load-error: ${shortMessage} (un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py)`,
			],
		});
	});

	it("still evaluates normally when the file is not in notOverlaid or is production code", () => {
		const helperError =
			"ImportError: cannot import name 'new_stub' from 'tests.helpers'";
		const helperTrees = treesOf({
			base: { "tests/helpers.py": "def old():\n    return 0\n" },
			commit: {
				"tests/helpers.py":
					"def old():\n    return 0\n\ndef new_stub():\n    return 2\n",
			},
			notOverlaid: [],
		});
		expect(sliceAddition(importErrorOf(helperError), helperTrees)).toBe(
			"new_stub in tests/helpers.py",
		);
		expect(judgeLoadErrors([helperError], helperTrees)).toEqual({
			red: true,
			lines: [
				`load-error: ${helperError} (the slice adds new_stub in tests/helpers.py)`,
			],
		});

		const prodError = "ModuleNotFoundError: No module named 'pkg.mod'";
		const prodTrees = treesOf({
			base: { "tests/helpers.py": "def old():\n    return 0\n" },
			commit: {
				"tests/helpers.py":
					"def old():\n    return 0\n\ndef new_stub():\n    return 2\n",
				"src/pkg/mod.py": "def value():\n    return 2\n",
			},
			notOverlaid: ["tests/helpers.py"],
		});
		expect(sliceAddition(importErrorOf(prodError), prodTrees)).toBe(
			"src/pkg/mod.py",
		);
		expect(judgeLoadErrors([prodError], prodTrees)).toEqual({
			red: true,
			lines: [`load-error: ${prodError} (the slice adds src/pkg/mod.py)`],
		});
	});

	it("un-overlaid support file under src/ says when --support takes it", () => {
		const errorText = "ModuleNotFoundError: No module named 'fixtures.helpers'";
		const trees = treesOf({
			base: { "src/fixtures/__init__.py": "" },
			commit: {
				"src/fixtures/__init__.py": "",
				"src/fixtures/helpers.py": "def new_stub():\n    return 2\n",
			},
			notOverlaid: ["src/fixtures/helpers.py"],
		});
		expect(sliceAddition(importErrorOf(errorText), trees)).toBeUndefined();
		const judged = judgeLoadErrors([errorText], trees);
		expect(judged).toEqual({
			red: false,
			lines: [
				`load-error: ${errorText} (un-overlaid test-support file src/fixtures/helpers.py: --support src/fixtures/helpers.py overlays it when the slice's approved contract names it)`,
			],
		});
		expect(judged.lines[0]).not.toContain("re-run with --support");
	});

	it("same-named module collision treats shared symbol as non-red un-overlaid support while prod-only symbol stays red", () => {
		const trees = treesOf({
			base: {
				"tests/helpers.py": "def old():\n    return 0\n",
				"src/helpers.py": "def old():\n    return 0\n",
			},
			commit: {
				"tests/helpers.py":
					"def old():\n    return 0\n\ndef new_stub():\n    return 2\n",
				"src/helpers.py":
					"def old():\n    return 0\n\ndef new_stub():\n    return 2\n\ndef prod_only():\n    return 3\n",
			},
			notOverlaid: ["tests/helpers.py"],
		});

		const sharedError =
			"ImportError: cannot import name 'new_stub' from 'helpers'";
		expect(sliceAddition(importErrorOf(sharedError), trees)).toBeUndefined();
		expect(judgeLoadErrors([sharedError], trees)).toEqual({
			red: false,
			lines: [
				`load-error: ${sharedError} (un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py)`,
			],
		});

		const prodOnlyError =
			"ImportError: cannot import name 'prod_only' from 'helpers'";
		expect(sliceAddition(importErrorOf(prodOnlyError), trees)).toBe(
			"prod_only in src/helpers.py",
		);
		expect(judgeLoadErrors([prodOnlyError], trees)).toEqual({
			red: true,
			lines: [
				`load-error: ${prodOnlyError} (the slice adds prod_only in src/helpers.py)`,
			],
		});
	});

	it(
		"reprove-red without --support does not treat an un-overlaid support symbol import as red (import)",
		() => {
			const repo = newRepo();
			put(repo, "rec.mjs", RECORDER);
			put(repo, "tests/__init__.py", "");
			put(repo, "tests/helpers.py", "def old():\n    return 0\n");
			commitAll(repo, "base");
			put(
				repo,
				"tests/helpers.py",
				"def old():\n    return 0\n\n\ndef new_stub():\n    return 2\n",
			);
			put(
				repo,
				"tests/test_mod.py",
				"from tests.helpers import new_stub\n\n\ndef test_mod():\n    assert new_stub() == 2\n",
			);
			const commit = commitAll(repo, "slice");
			const error =
				"ImportError: cannot import name 'new_stub' from 'tests.helpers'";
			const reportFile = join(tempDir(), "report.xml");
			writeFileSync(reportFile, collectionReport([["tests.test_mod", error]]));
			const result = runHelper(
				[
					"--commit",
					commit,
					"--test",
					"tests/test_mod.py::test_mod",
					"--",
					NODE,
					join(repo, "rec.mjs"),
					"--junitxml={report}",
					"--copy",
					reportFile,
					"--code",
					"2",
				],
				repo,
			);
			expect.soft(result.stderr).toBe("");
			expect
				.soft(linesOf(result, "load-error: "))
				.toEqual([
					`load-error: ${error} (un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py)`,
				]);
			expect
				.soft(linesOf(result, "test-result: "))
				.toEqual(["test-result: failed-to-load tests/test_mod.py::test_mod"]);
			expect.soft(lastLine(result.lines)).not.toBe("result: red (import)");
			expect
				.soft(lastLine(result.lines))
				.toBe(
					`result: broken: exit 2 (pytest: collection error or interrupted): ${error} (un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py)`,
				);
		},
		TEST_TIMEOUT,
	);
});
