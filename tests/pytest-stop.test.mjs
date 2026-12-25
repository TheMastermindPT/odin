// tests/pytest-stop.test.mjs: what a broken pytest run says of itself
// (skills/_shared/pytest-stop.mjs). In the run line, `odin reprove-red`'s summary and the
// proof record, an exit 4 that comes from an ordinary mistake (a test in a class named
// without it, a wrong base, a wrong path, a renamed file, a file that does not load) says
// which one and what to do, and never copies a line of the log. Every one of these runs
// stays broken. The cases run real pytest and need uv and a Python
// (fixtures/zoo/python.mjs); without them they skip, naming why. The exact text of each
// shape is in tests/pytest-stop-text.test.mjs.

import { readFileSync, symlinkSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
	pythonToolchain,
	sharedPytestVenv,
	venvPython,
} from "./fixtures/zoo/python.mjs";
import {
	cleanupZoo,
	odinIn,
	ZOO_TIMEOUT,
	zooRepo,
} from "./fixtures/zoo/repo.mjs";
import { records } from "./helpers/proof-fixtures.mjs";

afterEach(cleanupZoo);

const TOOLCHAIN = pythonToolchain();
let venv;
beforeAll(() => {
	if (!TOOLCHAIN.unavailable) venv = sharedPytestVenv();
}, ZOO_TIMEOUT);
afterAll(() => venv?.remove());

const A = "tests/test_a.py";
const OLD = "def test_old():\n    assert True\n";
const CODE = { "calc.py": "def total():\n    return 1\n" };
const BODY = "import calc\n    assert calc.total() == 1\n";
const NEW = `${OLD}\n\ndef test_new():\n    ${BODY}`;
const IN_CLASS = `${OLD}\n\nclass TestNew:\n    def test_new(self):\n        import calc\n        assert calc.total() == 1\n`;
const LOST = `ERROR: not found: ${A}::test_new`;

/** One commit per entry of `commits` on a branch (`null` deletes a file), and the call
    `args` makes of their ids, run with real pytest: its envelope and proof record. */
const prove = ({ commits, args, options = [] }) => {
	const repo = zooRepo();
	repo.put(".gitignore", ".venv/\n");
	const ids = commits.map((files, i) => {
		for (const [path, text] of Object.entries(files))
			if (text === null) repo.git("rm", "-q", path);
			else repo.put(path, text);
		return repo.commit(`c${i}`);
	});
	symlinkSync(join(venv.dir, ".venv"), join(repo.dir, ".venv"), "junction");
	const python = relative(repo.dir, venvPython(repo.dir)).replaceAll("\\", "/");
	const res = odinIn(repo.dir, [
		"reprove-red",
		...args(ids),
		"--link",
		".venv",
		"--",
		python,
		"-m",
		"pytest",
		"-p",
		"no:cacheprovider",
		...options,
		"--junitxml={report}",
		"{tests}",
	]);
	return {
		res,
		envelope: res.envelope(),
		record: records(repo.dir).at(-1),
		ids,
	};
};

const BASE = { [A]: OLD };
const slice = (files, base = BASE) => [base, { ...files, ...CODE }];
const last =
	(id, ...more) =>
	(ids) => ["--commit", ids.at(-1), "--test", id, ...more];
const sha = (id) => id.slice(0, 12);

/** A slice whose new test is a method its test class inherits from a changed helper. */
const INHERITED = {
	commits: slice(
		{
			"tests/shared.py":
				"class Shared:\n    def test_new(self):\n        import calc\n        assert calc.total() == 1\n",
			[A]: "from tests.shared import Shared\n\n\nclass TestNew(Shared):\n    pass\n",
		},
		{
			...BASE,
			"tests/__init__.py": "",
			"tests/shared.py": "class Shared:\n    pass\n",
		},
	),
};

const CASES = [
	{
		what: "a test in a class, named without it",
		commits: slice({ [A]: IN_CLASS }),
		args: last(`${A}::test_new`),
		says: () => [
			LOST,
			`pytest needs the class in the name: --test ${A}::TestNew::test_new`,
		],
	},
	{
		what: "a test in another class than the one named",
		commits: slice({ [A]: IN_CLASS }),
		args: last(`${A}::TestOld::test_new`),
		says: () => [
			`${A} has test_new under another name: --test ${A}::TestNew::test_new`,
		],
	},
	{
		what: "a test in no class, named with one",
		commits: slice({ [A]: NEW }),
		args: last(`${A}::TestNew::test_new`),
		says: () => [`${A} has test_new in no class: --test ${A}::test_new`],
		hides: /needs the class/,
	},
	{
		what: "a test in very many classes: three of them, and a count",
		commits: slice({
			[A]: Array.from(
				{ length: 60 },
				(_, i) =>
					`class TestNumber${i}:\n    def test_new(self):\n        assert False\n`,
			).join("\n\n"),
		}),
		args: last(`${A}::test_new`),
		says: () => [
			`--test ${A}::TestNumber2::test_new (and 57 more)`,
			"--test tests/test_a.py::TestNumber0::test_new or ",
		],
		hides: /TestNumber3|.{900}/,
	},
	{
		what: "a test in a base class: the classes that inherit it, not the base",
		commits: slice({
			[A]: "class Shared:\n    def test_new(self):\n        assert False\n\n\nclass Middle(Shared):\n    pass\n\n\nclass TestOne(Middle):\n    pass\n\n\nclass TestTwo(\n    Shared,\n):\n    pass\n",
		}),
		args: last(`${A}::test_new`),
		says: () => [
			`pytest needs the class in the name: --test ${A}::TestOne::test_new or --test ${A}::TestTwo::test_new`,
		],
		hides: /::(?:Shared|Middle)::/,
	},
	{
		what: "a unittest test in classes of any name: nothing about what pytest collects",
		commits: slice({
			[A]: "import unittest\nfrom unittest import TestCase as Case\n\n\nclass Base(unittest.TestCase):\n    pass\n\n\nclass Total(Base):\n    def test_new(self):\n        assert False\n\n\nclass Other(Case):\n    def test_new(self):\n        assert False\n",
		}),
		args: last(`${A}::test_new`),
		says: () => [
			`pytest needs the class in the name: --test ${A}::Total::test_new or --test ${A}::Other::test_new`,
		],
		hides: /collect/,
	},
	{
		what: "a misspelt class while a changed helper has the same test: the class first, then the helper",
		commits: slice(
			{ [A]: IN_CLASS, "tests/shared.py": "def test_new():\n    pass\n" },
			{ ...BASE, "tests/shared.py": "" },
		),
		args: last(`${A}::TestNwe::test_new`),
		says: (ids) => [
			`under another name: --test ${A}::TestNew::test_new; or ${sha(ids[1])} defines test_new in tests/shared.py`,
		],
	},
	{
		what: "a test inherited from a changed helper the copy leaves out",
		...INHERITED,
		args: last(`${A}::TestNew::test_new`),
		says: (ids) => [
			`${sha(ids[1])} defines test_new in tests/shared.py, which the copy left at its base version`,
			"re-run with --support tests/shared.py",
		],
		hides: /check the name/,
	},
	{
		what: "a test a changed helper may make: what to check, and the helper",
		commits: slice(
			{
				[A]: `from tests.shared import *\n\n\n${OLD}`,
				"tests/shared.py": "test_new = lambda: None\n",
			},
			{ ...BASE, "tests/__init__.py": "", "tests/shared.py": "" },
		),
		args: last(`${A}::test_new`),
		says: () => [
			`no "def test_new" found in ${A} at `,
			"when it comes from another file, overlay that one with --support, since the copy left these at their base version: tests/shared.py",
		],
	},
	{
		what: "a name with letters beyond ASCII, in a class so named",
		commits: slice({
			[A]: "class TestAção:\n    def test_ação(self):\n        assert False\n",
		}),
		args: last(`${A}::test_ação`, "--env", "PYTHONUTF8=1"),
		says: () => [
			`pytest needs the class in the name: --test ${A}::TestAção::test_ação`,
		],
	},
	{
		what: "a name the console cannot write: nothing that rests on the name",
		commits: slice({
			[A]: "class TestNew:\n    def test_ação(self):\n        assert False\n",
		}),
		args: last(`${A}::test_ação`, "--env", "PYTHONIOENCODING=latin-1"),
		says: () => ["check each --test against what pytest --collect-only prints"],
		hides: /needs the class|found in|has no/,
	},
	{
		what: "a path written with ./",
		commits: slice({ [A]: IN_CLASS }),
		args: last(`./${A}::test_new`),
		says: () => [
			`pytest needs the class in the name: --test ${A}::TestNew::test_new`,
		],
	},
	{
		what: "a renamed file's old path written with ./",
		commits: slice({ [A]: null, "tests/test_z.py": NEW }),
		args: last(`./${A}::test_new`),
		says: () => ["but it has tests/test_z.py::test_new: name it so"],
	},
	{
		what: "a path in another case, on Windows",
		only: "win32",
		commits: slice({ [A]: IN_CLASS }),
		args: last("Tests/Test_A.py::test_new"),
		says: () => [
			`pytest needs the class in the name: --test ${A}::TestNew::test_new`,
		],
	},
	{
		what: "a conftest whose error holds a password: its file and class",
		why: "a file did not load",
		commits: slice({
			[A]: NEW,
			"tests/conftest.py": `raise RuntimeError("no database at postgres://user:${"hunter2"}@host")\n`,
		}),
		args: last(`${A}::test_new`),
		says: () => ["tests/conftest.py: RuntimeError; what pytest said is not"],
		hides: /hunter2|postgres/,
		logs: "hunter2",
	},
	{
		what: "a test file whose error holds a long password, which pytest cuts",
		why: "a file did not load",
		commits: slice({
			[A]: `raise RuntimeError("postgres://admin:${"hunter2".repeat(20)}@host")\n`,
		}),
		args: last(`${A}::test_new`),
		says: () => [`${A}: RuntimeError; what pytest said is not`],
		hides: /hunter2|postgres/,
		logs: "hunter2",
	},
	{
		what: "a name the file does not have",
		commits: slice({ [A]: NEW }),
		args: last(`${A}::test_nwe`),
		says: (ids) => [
			`no "def test_nwe" found in ${A} at ${sha(ids[1])}: check the name, or give the commit that adds the test with --commit`,
		],
	},
	{
		what: "one lost test among two: the one that is lost",
		commits: slice({ [A]: NEW }),
		args: last(`${A}::test_new`, "--test", `${A}::test_gone`),
		says: () => [`no "def test_gone" found in ${A}`],
	},
	{
		what: "a commit from before the test, with --expect green too",
		commits: [BASE, CODE, { [A]: NEW }],
		args: (ids) => [
			"--commit",
			ids[1],
			"--expect",
			"green",
			"--test",
			`${A}::test_new`,
		],
		says: (ids) => [
			`no "def test_new" found in ${A} at ${sha(ids[1])}: check the name`,
		],
	},
	{
		what: "a base the slice did not start from",
		commits: [BASE, { [A]: NEW, ...CODE }, { [A]: OLD }],
		args: (ids) => [
			"--commit",
			ids[1],
			"--base",
			ids[2],
			"--expect",
			"green",
			"--test",
			`${A}::test_new`,
		],
		says: (ids) => [
			`the base ${sha(ids[2])} lacks test_new and ${sha(ids[1])} has it, but the slice did not start from that base: give the commit it started from with --base`,
		],
	},
	{
		what: "a path from another folder",
		commits: [
			{ "pkg/tests/test_a.py": OLD },
			{ "pkg/tests/test_a.py": NEW, "pkg/calc.py": CODE["calc.py"] },
		],
		args: last(`${A}::test_new`),
		says: (ids) => [
			`ERROR: file or directory not found: ${A}::test_new`,
			`${sha(ids[1])} has no ${A}, but it has pkg/tests/test_a.py::test_new: name it so`,
		],
	},
	{
		what: "the old name of a renamed file",
		commits: slice({ [A]: null, "tests/test_z.py": NEW }),
		args: last(`${A}::test_new`),
		says: (ids) => [
			`${sha(ids[1])} has no ${A}, but it has tests/test_z.py::test_new: name it so`,
		],
	},
	{
		what: "a case id the table does not have",
		commits: slice({
			[A]: `import pytest\n\n\n@pytest.mark.parametrize("a", ["x"])\ndef test_new(a):\n    assert False\n`,
		}),
		args: last(`${A}::test_new[y]`),
		says: () => [
			`${A} has test_new, but pytest found no case [y] of it: name the whole test`,
		],
	},
	{
		what: "a test made only when the code is there",
		commits: slice(
			{
				[A]: `${OLD}\n\nimport calc\n\nif hasattr(calc, "total"):\n\n    def test_new():\n        assert calc.total() == 1\n`,
			},
			{ ...BASE, "calc.py": "" },
		),
		args: last(`${A}::test_new`),
		says: () => [`${A} has test_new, but pytest did not collect it there`],
	},
	{
		what: "a file that needs a changed helper the copy leaves out",
		why: "a file did not load",
		commits: slice(
			{
				[A]: `from tests.helpers import made\n${NEW}`,
				"tests/helpers.py": "made = 1\n",
			},
			{ ...BASE, "tests/helpers.py": "", "tests/__init__.py": "" },
		),
		args: last(`${A}::test_new`),
		says: () => [
			`${A}: ImportError on module tests.helpers; un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py`,
		],
	},
	{
		what: "an option pytest does not know: its name, not its value",
		why: "usage error",
		commits: slice({ [A]: NEW }),
		args: last(`${A}::test_new`),
		options: ["--no-such-option=hunter2"],
		says: () => ["error: unrecognized arguments: --no-such-option"],
		hides: /hunter2/,
		logs: "hunter2",
	},
	{
		what: "a plugin pytest misses",
		why: "usage error",
		commits: slice(
			{ [A]: NEW },
			{
				...BASE,
				"pytest.ini": "[pytest]\nrequired_plugins = pytest-nowhere\n",
			},
		),
		args: last(`${A}::test_new`),
		says: () => ["ERROR: Missing required plugins: pytest-nowhere"],
	},
];

describe("pytest's exit 4 says what happened, and stays broken", () => {
	for (const { what, why, says, hides, only, logs = "", ...call } of CASES)
		it.skipIf(only !== undefined && only !== process.platform)(
			what,
			(ctx) => {
				if (TOOLCHAIN.unavailable) ctx.skip(TOOLCHAIN.unavailable);
				const { res, envelope, record, ids } = prove(call);
				expect(res.status).toBe(2);
				expect(envelope).toMatchObject({ verdict: "broken", data: null });
				const { summary } = envelope;
				expect(summary).toContain(
					`run broken: exit 4 (pytest: ${why ?? "no such test in the copy that ran"}): `,
				);
				for (const said of says(ids)) expect(summary).toContain(said);
				expect(summary).not.toMatch(/odin-rr-|\n/);
				expect(record).toMatchObject({ verdict: "broken", summary });
				if (hides !== undefined) {
					expect(summary).not.toMatch(hides);
					expect(JSON.stringify(record)).not.toMatch(hides);
				}
				// What is not told stands in the log the output names.
				const log = envelope.diagnostics.find((d) => d.startsWith("log: "));
				expect(readFileSync(log.slice(5), "utf-8")).toContain(logs);
			},
			ZOO_TIMEOUT,
		);

	it(
		"the --support it names proves the inherited test",
		(ctx) => {
			if (TOOLCHAIN.unavailable) ctx.skip(TOOLCHAIN.unavailable);
			const { envelope } = prove({
				...INHERITED,
				args: last(`${A}::TestNew::test_new`, "--support", "tests/shared.py"),
			});
			expect(envelope.verdict, envelope.summary).toBe("acceptable");
		},
		ZOO_TIMEOUT,
	);

	it(
		"on the commit side: the red is not proven, and the way on is the test's full name, not another run",
		(ctx) => {
			if (TOOLCHAIN.unavailable) ctx.skip(TOOLCHAIN.unavailable);
			// Its import of the slice's module stops the base, so only the commit tells.
			const { envelope } = prove({
				commits: [
					{ [A]: OLD, "app/__init__.py": "" },
					{
						[A]: `import app.calc\n\n\nclass TestNew:\n    def test_new(self):\n        assert app.calc.total() == 1\n`,
						"app/calc.py": CODE["calc.py"],
					},
				],
				args: last(`${A}::test_new`),
			});
			expect(envelope.verdict).toBe("uncertain");
			expect(envelope.summary).toContain(
				`pytest needs the class in the name: --test ${A}::TestNew::test_new`,
			);
			expect(envelope.summary).toContain(
				"To go on: give the call what that says, then prove it again",
			);
			expect(envelope.summary).not.toContain("run it again");
		},
		ZOO_TIMEOUT,
	);
});
