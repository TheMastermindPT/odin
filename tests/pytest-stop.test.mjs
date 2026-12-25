// tests/pytest-stop.test.mjs: what a broken pytest run says of itself
// (skills/_shared/pytest-stop.mjs). The run line, `odin reprove-red`'s summary and the
// proof record keep pytest's own line, since the log is not kept with the record; and an
// exit 4 that comes from an ordinary mistake (a test in a class named without it, a wrong
// base, a wrong path, a renamed file, a file that does not load) says which one and what
// to do. Every one of these runs stays broken. The cases run real pytest and need uv and a
// Python (fixtures/zoo/python.mjs); without them they skip, naming why.

import { symlinkSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { stopLine } from "../skills/_shared/pytest-stop.mjs";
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

describe("stopLine", () => {
	const TOP = "C:\\tmp\\copy";
	it.each([
		[
			"a test that is not there, its path from the copy's top",
			"\nERROR: not found: C:\\tmp\\copy\\tests\\test_a.py::test_b\n(no match in any of [<Module test_a.py>])\n",
			"ERROR: not found: tests\\test_a.py::test_b",
		],
		[
			"a usage error: the line that says what was wrong",
			"ERROR: usage: python -m pytest [options] [file_or_dir]\npython -m pytest: error: unrecognized arguments: --cov=x\n  inifile: None\n",
			"python -m pytest: error: unrecognized arguments: --cov=x",
		],
		[
			"a conftest that does not load",
			"ImportError while loading conftest 'C:/tmp/copy/tests/conftest.py'.\r\nE   ImportError: x\r\n",
			"ImportError while loading conftest 'tests/conftest.py'.",
		],
		[
			"a file that failed to collect",
			"=== short test summary info ===\nERROR tests/test_a.py - ValueError: x\n",
			"ERROR tests/test_a.py - ValueError: x",
		],
		[
			"an internal error",
			"INTERNALERROR> Traceback (most recent call last):\nINTERNALERROR>   File \"x.py\", line 1\nINTERNALERROR> KeyError: 'a'\n",
			"INTERNALERROR> KeyError: 'a'",
		],
		["colours", "\u001b[31mERROR: bad\u001b[0m\n", "ERROR: bad"],
		["nothing of pytest's", "hello\nthe ERROR: is not first\n", undefined],
	])("%s", (_what, log, line) => {
		expect(stopLine(log, TOP)).toBe(line);
	});

	it("is one line of at most 200 characters", () => {
		const line = stopLine(`ERROR: ${"x".repeat(900)}\nmore\n`, TOP);
		expect(line).toHaveLength(200);
		expect(line).toMatch(/^ERROR: x+\.\.\.$/);
	});
});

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
			`pytest needs the class in the name: --test ${A}::TestNew::test_new`,
		],
	},
	{
		what: "a name the file does not have",
		commits: slice({ [A]: NEW }),
		args: last(`${A}::test_nwe`),
		says: (ids) => [
			`${A} at ${sha(ids[1])} has no test_nwe: check the name, or give the commit that adds the test with --commit`,
		],
	},
	{
		what: "one lost test among two: the one that is lost",
		commits: slice({ [A]: NEW }),
		args: last(`${A}::test_new`, "--test", `${A}::test_gone`),
		says: () => ["has no test_gone: check the name"],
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
		says: (ids) => [`${A} at ${sha(ids[1])} has no test_new: check the name`],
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
			`the base ${sha(ids[2])} lacks it and ${sha(ids[1])} has it, but the slice did not start from that base: give the commit it started from with --base`,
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
		says: () => [`${A} has test_new, but no case [y]: name the whole test`],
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
			"ERROR: found no collectors for ",
			"cannot import name 'made'",
			"re-run with --support tests/helpers.py",
		],
	},
	{
		what: "an option pytest does not know",
		why: "usage error",
		commits: slice({ [A]: NEW }),
		args: last(`${A}::test_new`),
		options: ["--no-such-option"],
		says: () => ["error: unrecognized arguments: --no-such-option"],
	},
];

describe("pytest's exit 4 says what happened, and stays broken", () => {
	for (const { what, why, says, ...call } of CASES)
		it(
			what,
			(ctx) => {
				if (TOOLCHAIN.unavailable) ctx.skip(TOOLCHAIN.unavailable);
				const { res, envelope, record, ids } = prove(call);
				expect(res.status).toBe(2);
				expect(envelope).toMatchObject({ verdict: "broken", data: null });
				const summary = envelope.summary.replaceAll("\\", "/");
				expect(summary).toContain(
					`run broken: exit 4 (pytest: ${why ?? "no such test in the copy that ran"}): `,
				);
				for (const said of says(ids)) expect(summary).toContain(said);
				expect(summary).not.toMatch(/odin-rr-|\n/);
				expect(record).toMatchObject({
					verdict: "broken",
					summary: envelope.summary,
				});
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
