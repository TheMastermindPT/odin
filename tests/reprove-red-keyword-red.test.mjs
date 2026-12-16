// tests/reprove-red-keyword-red.test.mjs — a Python test module that fails to load
// because it passes a keyword argument the slice adds (a new dataclass field, a new
// function parameter) is the slice's import red, like an import of a name the slice
// adds. Any other TypeError stays broken (degrade-distinguishes-broken).

import { rmSync, writeFileSync } from "node:fs";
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

/** Trees from two `{ path: text }` maps, as reprove-red builds them from git. */
const treesOf = ({ base = {}, commit = {}, notOverlaid } = {}) => ({
	base: "base",
	commit: "commit",
	baseFiles: Object.keys(base),
	commitFiles: Object.keys(commit),
	textAt: (rev, path) => (rev === "base" ? base[path] : commit[path]),
	...(notOverlaid === undefined ? {} : { notOverlaid }),
});

const FACTS_BASE =
	"from dataclasses import dataclass\n\n\n@dataclass(frozen=True)\nclass Facts:\n    a: int\n";
const FACTS_SLICE =
	"from dataclasses import dataclass\n\n\n@dataclass(frozen=True)\nclass Facts:\n    a: int\n    b: int = 0\n";
const INIT_ERROR =
	"TypeError: Facts.__init__() got an unexpected keyword argument 'b'";

describe("importErrorOf reads an unexpected keyword argument", () => {
	it("names the keyword and the class of an __init__", () => {
		expect(importErrorOf(INIT_ERROR)).toEqual({
			message: INIT_ERROR,
			keyword: "b",
			owner: "Facts",
			kind: "class",
		});
	});

	it("names the class of a NamedTuple's __new__", () => {
		const error =
			"TypeError: P.__new__() got an unexpected keyword argument 'b'";
		expect(importErrorOf(error)).toMatchObject({ owner: "P", kind: "class" });
	});

	it("names the function of a plain call, and the class of a method", () => {
		const call = "TypeError: make() got an unexpected keyword argument 'b'";
		const method = "TypeError: C.m() got an unexpected keyword argument 'b'";
		expect(importErrorOf(call)).toEqual({
			message: call,
			keyword: "b",
			owner: "make",
			kind: "def",
		});
		expect(importErrorOf(method)).toMatchObject({
			owner: "m",
			kind: "def",
			within: "C",
		});
	});

	it("names a class defined inside a function", () => {
		const local =
			"TypeError: build.<locals>.Facts.__init__() got an unexpected keyword argument 'b'";
		expect(importErrorOf(local)).toMatchObject({
			keyword: "b",
			owner: "Facts",
		});
	});

	it("reads no owner from an __init__ with no class name (older Python)", () => {
		expect(
			importErrorOf(
				"TypeError: __init__() got an unexpected keyword argument 'b'",
			),
		).toBeUndefined();
	});

	it("reads nothing from another TypeError", () => {
		expect(
			importErrorOf(
				"TypeError: f() missing 1 required positional argument: 'b'",
			),
		).toBeUndefined();
	});
});

describe("judgeLoadErrors on an unexpected keyword argument", () => {
	it("is red when the slice adds the field to the class", () => {
		const trees = treesOf({
			base: { "src/facts.py": FACTS_BASE },
			commit: { "src/facts.py": FACTS_SLICE },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees)).toEqual({
			red: true,
			lines: [
				`load-error: ${INIT_ERROR} (the slice adds b to Facts in src/facts.py)`,
			],
		});
	});

	it("is red when the slice adds the class itself", () => {
		const trees = treesOf({
			base: { "src/other.py": "x = 1\n" },
			commit: { "src/other.py": "x = 1\n", "src/facts.py": FACTS_SLICE },
		});
		expect(sliceAddition(importErrorOf(INIT_ERROR), trees)).toBe(
			"b to Facts in src/facts.py",
		);
	});

	it("is red when the slice adds a parameter to a function", () => {
		const error = "TypeError: make() got an unexpected keyword argument 'b'";
		const trees = treesOf({
			base: { "src/mk.py": "def make(a):\n    return a\n" },
			commit: {
				"src/mk.py": "def make(\n    a,\n    b=0,\n):\n    return a + b\n",
			},
		});
		expect(judgeLoadErrors([error], trees).red).toBe(true);
	});

	it("is red when the keyword's word is elsewhere in the file at the base", () => {
		const trees = treesOf({
			base: { "src/facts.py": `${FACTS_BASE}\n\nb = 3\n` },
			commit: { "src/facts.py": `${FACTS_SLICE}\n\nb = 3\n` },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(true);
	});

	it("stays broken when the class already had the keyword at the base", () => {
		const trees = treesOf({
			base: { "src/facts.py": FACTS_SLICE },
			commit: { "src/facts.py": `${FACTS_SLICE}    c: int = 0\n` },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees)).toEqual({
			red: false,
			lines: [
				`load-error: ${INIT_ERROR} (not an import of something the slice adds)`,
			],
		});
	});

	it("stays broken when the slice adds the keyword to another class only", () => {
		const other = "\n\nclass Other:\n    b: int = 0\n";
		const trees = treesOf({
			base: { "src/facts.py": FACTS_BASE },
			commit: { "src/facts.py": `${FACTS_BASE}${other}` },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(false);
	});

	it("is red for a field after a multi-line class header", () => {
		const header = "class Facts(\n    Base,\n):\n    a: int\n";
		const trees = treesOf({
			base: { "src/facts.py": header },
			commit: { "src/facts.py": `${header}    b: int = 0\n` },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(true);
	});

	it("is red for a field after a comment at column 0 inside the class", () => {
		const head = "class Facts:\n    a: int\n# note\n";
		const trees = treesOf({
			base: { "src/facts.py": head },
			commit: { "src/facts.py": `${head}    b: int = 0\n` },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(true);
	});

	it("is red for a file with Windows line endings", () => {
		const trees = treesOf({
			base: { "src/facts.py": FACTS_BASE.replaceAll("\n", "\r\n") },
			commit: { "src/facts.py": FACTS_SLICE.replaceAll("\n", "\r\n") },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(true);
	});

	it("is red for a parameter the slice adds to an explicit __init__", () => {
		const cls = (params) =>
			`class Facts:\n    def __init__(self, ${params}):\n        self.a = a\n`;
		const trees = treesOf({
			base: { "src/facts.py": cls("a") },
			commit: { "src/facts.py": cls("a, *, b=0") },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(true);
	});

	it("is red for a NamedTuple field the slice adds", () => {
		const error =
			"TypeError: P.__new__() got an unexpected keyword argument 'b'";
		const tuple = "class P(NamedTuple):\n    a: int\n";
		const trees = treesOf({
			base: { "src/p.py": tuple },
			commit: { "src/p.py": `${tuple}    b: int = 0\n` },
		});
		expect(judgeLoadErrors([error], trees).red).toBe(true);
	});

	it("is red for an async function's keyword-only parameter", () => {
		const error = "TypeError: fetch() got an unexpected keyword argument 'b'";
		const trees = treesOf({
			base: { "src/f.py": "async def fetch(a):\n    return a\n" },
			commit: { "src/f.py": "async def fetch(a, *, b=0):\n    return a\n" },
		});
		expect(judgeLoadErrors([error], trees).red).toBe(true);
	});

	it("is red for a method's parameter inside its own class", () => {
		const error = "TypeError: C.m() got an unexpected keyword argument 'b'";
		const trees = treesOf({
			base: { "src/c.py": "class C:\n    def m(self, a):\n        pass\n" },
			commit: {
				"src/c.py": "class C:\n    def m(self, a, b=0):\n        pass\n",
			},
		});
		expect(judgeLoadErrors([error], trees).red).toBe(true);
	});

	it("stays broken when the slice adds the parameter to a same-named method of another class", () => {
		const error = "TypeError: C.m() got an unexpected keyword argument 'b'";
		const base = "class C:\n    def m(self, a):\n        pass\n";
		const trees = treesOf({
			base: { "src/c.py": base },
			commit: {
				"src/c.py": `${base}\n\nclass D:\n    def m(self, a, b=0):\n        pass\n`,
			},
		});
		expect(judgeLoadErrors([error], trees).red).toBe(false);
	});

	it.each([
		["a comment", "    # b is coming\n"],
		["a docstring", '    """Holds b later."""\n'],
		[
			"a method parameter",
			"    def scaled(self, b):\n        return self.a * b\n",
		],
		["a nested line", "    def f(self):\n        b = 1\n        return b\n"],
	])("stays broken when the slice adds the keyword only in %s", (_, added) => {
		const trees = treesOf({
			base: { "src/facts.py": FACTS_BASE },
			commit: { "src/facts.py": `${FACTS_BASE}${added}` },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(false);
	});

	it("stays broken when the slice adds a function's word only in its body", () => {
		const error = "TypeError: make() got an unexpected keyword argument 'b'";
		const trees = treesOf({
			base: { "src/mk.py": "def make(a):\n    return a\n" },
			commit: { "src/mk.py": "def make(a):\n    b = a\n    return b\n" },
		});
		expect(judgeLoadErrors([error], trees).red).toBe(false);
	});

	it("stays broken when a one-line function is followed by a new function with the keyword", () => {
		const error = "TypeError: make() got an unexpected keyword argument 'b'";
		const base = "def make(a): return a\n";
		const trees = treesOf({
			base: { "src/mk.py": base },
			commit: { "src/mk.py": `${base}\n\ndef other(b):\n    return b\n` },
		});
		expect(judgeLoadErrors([error], trees).red).toBe(false);
	});

	it("is red for a field the slice adds to a one-line class", () => {
		const trees = treesOf({
			base: { "src/facts.py": "class Facts: a: int\n" },
			commit: { "src/facts.py": "class Facts: a: int; b: int = 0\n" },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(true);
	});

	it("stays broken when the keyword only appears in a default value", () => {
		const error = "TypeError: make() got an unexpected keyword argument 'b'";
		const trees = treesOf({
			base: { "src/mk.py": "b = 2\n\n\ndef make(a=(1,)):\n    return a\n" },
			commit: {
				"src/mk.py": "b = 2\n\n\ndef make(a=(1, b)):\n    return a\n",
			},
		});
		expect(judgeLoadErrors([error], trees).red).toBe(false);
	});

	it("stays broken when a field-like line is inside a new multi-line docstring", () => {
		const cls = (doc) =>
			`class Facts:\n${doc}    def __init__(self, a):\n        pass\n`;
		const trees = treesOf({
			base: { "src/facts.py": cls("") },
			commit: {
				"src/facts.py": cls('    """Example:\n    b: int\n    """\n'),
			},
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(false);
	});

	it("stays broken when the slice adds the parameter to a nested class's same-named method", () => {
		const error = "TypeError: C.m() got an unexpected keyword argument 'b'";
		const base = "class C:\n    def m(self, a):\n        pass\n";
		const trees = treesOf({
			base: { "src/c.py": base },
			commit: {
				"src/c.py": `${base}\n    class D:\n        def m(self, a, b=0):\n            pass\n`,
			},
		});
		expect(judgeLoadErrors([error], trees).red).toBe(false);
	});

	it("stays broken when only a nested class of the same name gets the field", () => {
		const trees = treesOf({
			base: { "src/facts.py": `${FACTS_BASE}\n\nclass Box:\n    pass\n` },
			commit: {
				"src/facts.py": `${FACTS_BASE}\n\nclass Box:\n    class Facts:\n        b: int = 0\n`,
			},
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(false);
	});

	it("is red for a class defined inside a function", () => {
		const error =
			"TypeError: build.<locals>.Facts.__init__() got an unexpected keyword argument 'b'";
		const fn = (fields) =>
			`def build():\n    class Facts:\n${fields}    return Facts\n`;
		const trees = treesOf({
			base: { "src/b.py": fn("        a: int\n") },
			commit: { "src/b.py": fn("        a: int\n        b: int = 0\n") },
		});
		expect(judgeLoadErrors([error], trees).red).toBe(true);
	});

	it("is red when a string default holds brackets and colons", () => {
		const error = "TypeError: make() got an unexpected keyword argument 'b'";
		const trees = treesOf({
			base: { "src/mk.py": 'def make(a="(:"):\n    return a\n' },
			commit: { "src/mk.py": 'def make(a="(:", b=0):\n    return a\n' },
		});
		expect(judgeLoadErrors([error], trees).red).toBe(true);
	});

	it("stays broken when no file defines the class", () => {
		const trees = treesOf({
			base: { "src/x.py": "x = 1\n" },
			commit: { "src/x.py": "x = 2\n" },
		});
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(false);
	});

	it("reads only the files the slice changes, when they are given", () => {
		const trees = {
			...treesOf({
				base: { "src/facts.py": FACTS_BASE },
				commit: { "src/facts.py": FACTS_SLICE },
			}),
			changedFiles: ["src/other.py"],
		};
		expect(judgeLoadErrors([INIT_ERROR], trees).red).toBe(false);
	});

	it("points an un-overlaid test-support definition to --support", () => {
		const trees = treesOf({
			base: { "tests/helpers.py": FACTS_BASE },
			commit: { "tests/helpers.py": FACTS_SLICE },
			notOverlaid: ["tests/helpers.py"],
		});
		expect(judgeLoadErrors([INIT_ERROR], trees)).toEqual({
			red: false,
			lines: [
				`load-error: ${INIT_ERROR} (un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py)`,
			],
		});
	});
});

/** pytest's report when test modules fail to collect: one error record each. */
const collectionReport = (errors) =>
	`<?xml version="1.0" encoding="utf-8"?><testsuites name="pytest tests"><testsuite name="pytest" errors="${errors.length}">${errors
		.map(
			([module, error]) =>
				`<testcase classname="" name="${module}"><error message="collection failure">tests\\x.py:3: in &lt;module&gt;\nE   ${error}</error></testcase>`,
		)
		.join("")}</testsuite></testsuites>`;

describe("reprove-red when a named test's module passes a keyword the slice adds", () => {
	it.each([
		["the slice only adds the field", {}],
		[
			"the slice also deletes a file that sorts first",
			{ "src/aaa_old.py": "old = 1\n" },
		],
	])(
		"is red (import) with the test failed-import, on pytest's exit 4, when %s",
		(_, deleted) => {
			const repo = newRepo();
			put(repo, "rec.mjs", RECORDER);
			put(repo, "src/facts.py", FACTS_BASE);
			for (const [path, text] of Object.entries(deleted)) put(repo, path, text);
			commitAll(repo, "base");
			for (const path of Object.keys(deleted)) rmSync(join(repo, path));
			put(repo, "src/facts.py", FACTS_SLICE);
			put(
				repo,
				"tests/test_x.py",
				"from facts import Facts\n\nF = Facts(a=1, b=2)\n\n\ndef test_b1_x():\n    assert F.b == 2\n",
			);
			const commit = commitAll(repo, "slice");
			const reportFile = join(tempDir(), "report.xml");
			writeFileSync(
				reportFile,
				collectionReport([["tests.test_x", INIT_ERROR]]),
			);
			const testId = "tests/test_x.py::test_b1_x";
			const result = runHelper(
				[
					"--commit",
					commit,
					"--test",
					testId,
					"--",
					NODE,
					join(repo, "rec.mjs"),
					"--junitxml={report}",
					"--copy",
					reportFile,
					"--code",
					"4",
				],
				repo,
			);
			const linesOf = (prefix) =>
				result.lines.filter((line) => line.startsWith(prefix));
			expect.soft(result.stderr).toBe("");
			expect
				.soft(linesOf("load-error: "))
				.toEqual([
					`load-error: ${INIT_ERROR} (the slice adds b to Facts in src/facts.py)`,
				]);
			expect
				.soft(linesOf("test-result: "))
				.toEqual([`test-result: failed-import ${testId}`]);
			expect.soft(lastLine(result.lines)).toBe("result: red (import)");
		},
		TEST_TIMEOUT,
	);
});
