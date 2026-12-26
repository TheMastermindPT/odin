// tests/pytest-stop-text.test.mjs: the exact text pytestStop builds from pytest's log
// (skills/_shared/pytest-stop.mjs), one case for each shape it knows. A line of any other
// shape is never copied, so no secret in a log reaches the text, whatever its form. The logs
// are pytest's own, shortened. tests/pytest-stop.test.mjs runs real pytest.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { pytestStop } from "../skills/_shared/pytest-stop.mjs";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

const A = "tests/test_a.py";
const COPY = "C:\\tmp\\copy";
const FILES = [A, "tests/conftest.py", "tests/helpers.py"];

/** `exit <code> (pytest: <why>)<detail>` for a run with this log and these load errors. */
const told = ({ log = "", loads = [], code = 4 }) => {
	const dir = mkdtempSync(join(tmpdir(), "odin-pytest-stop-"));
	dirs.push(dir);
	writeFileSync(join(dir, "log"), log);
	const run = {
		code,
		log: join(dir, "log"),
		scratch: COPY,
		runDir: COPY,
		named: [{ path: A, name: "test_new" }],
		plan: { paths: [A], tests: [A], notOverlaid: ["tests/helpers.py"] },
		from: "b".repeat(40),
	};
	const { why = "-", detail } = pytestStop(
		run,
		loads.map((load) => `load-error: ${load}`),
		() => ({
			base: "b".repeat(40),
			commit: "c".repeat(40),
			baseFiles: FILES,
			commitFiles: FILES,
			textAt: () => "",
		}),
	);
	return `${why}${detail}`;
};

const NOT_ADDED = "(not an import of something the slice adds)";
const IN_LOG =
	"what pytest said is not kept here: read the log that odin reprove-red names in its output";
const CONFTEST = `ImportError while loading conftest '${COPY}\\tests\\conftest.py'.\n`;
const USAGE = "ERROR: usage: python -m pytest [options] [file_or_dir] [...]\n";

const SHAPES = [
	["a run that said nothing", {}, "-"],
	[
		"a test that is not there",
		{
			log: `\nERROR: not found: ${COPY}\\tests\\test_a.py::test_new\n(no match in any of [<Module test_a.py>])\n`,
		},
		`no such test in the copy that ran: ERROR: not found: ${A}::test_new; no "def test_new" found in ${A} at cccccccccccc: check the name, or give the commit that adds the test with --commit; or, when it comes from another file, overlay that one with --support, since the copy left these at their base version: tests/helpers.py`,
	],
	[
		"a file that is not there, of no named test",
		{ log: "ERROR: file or directory not found: tests/gone.py\n" },
		"no such test in the copy that ran: check each --test against what pytest --collect-only prints on the commit",
	],
	[
		"options pytest does not know: their names, never a value",
		{
			log: `${USAGE}python -m pytest: error: unrecognized arguments: --token=abc --cov src -n4 --keyABC1\n`,
		},
		"-: error: unrecognized arguments: --token and --cov and -n",
	],
	[
		"arguments it does not know that are no option",
		{ log: `${USAGE}pytest: error: unrecognized arguments: abc\n` },
		"-: error: unrecognized arguments",
	],
	[
		"a plugin that is missing",
		{ log: "ERROR: Missing required plugins: pytest-cov>=5, pytest-xdist\n" },
		"-: ERROR: Missing required plugins: pytest-cov and pytest-xdist",
	],
	[
		"an error while a conftest loads: its file and class",
		{ log: CONFTEST, loads: [`RuntimeError: no abc ${NOT_ADDED}`] },
		`a file did not load: tests/conftest.py: RuntimeError; ${IN_LOG}`,
	],
	[
		"an exception of a library: its class without the package",
		{ loads: [`sqlalchemy.exc.OperationalError: (x) abc ${NOT_ADDED}`] },
		`a file did not load: OperationalError; ${IN_LOG}`,
	],
	[
		"a module that is missing",
		{
			log: `ERROR: found no collectors for ${COPY}\\tests\\test_a.py::test_new\n`,
			loads: [`ModuleNotFoundError: No module named 'a.b' ${NOT_ADDED}`],
		},
		`a file did not load: ${A}: ModuleNotFoundError on module a.b; ${IN_LOG}`,
	],
	[
		"a name a helper left out of the copy would give",
		{
			loads: [
				"ImportError: cannot import name 'x' from 'tests.helpers' (un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py)",
			],
		},
		"a file did not load: ImportError on module tests.helpers; un-overlaid test-support file tests/helpers.py: re-run with --support tests/helpers.py",
	],
	[
		"two files that did not load: neither is named for the one error",
		{
			code: 2,
			log: `ERROR ${A} - abc\nERROR tests/conftest.py - abc\n`,
			loads: [
				"ModuleNotFoundError: No module named 'c' (the slice adds c.py)",
				`SyntaxError: abc ${NOT_ADDED}`,
			],
		},
		`-: SyntaxError; ${IN_LOG}`,
	],
	[
		"any other line",
		{ code: 3, log: "INTERNALERROR> KeyError: 'abc'\n" },
		`-: ${IN_LOG}`,
	],
];

describe("the text of a pytest run that proves nothing", () => {
	it.each(SHAPES)("%s", (_what, run, text) => {
		expect(told(run)).toBe(text);
	});
});

const SECRET = "hunter2secret";
const HOSTILE = [
	["a password cut at 80 columns", `postgres://admin:${SECRET}...`],
	["a token after a written line end", `\\n${SECRET}: Error`],
	["a token after a written colour code", `\\x1b[31m${SECRET}`],
	["a URL escaped as JSON", `postgres:\\/\\/admin:${SECRET}@db`],
	["a bearer token", `Authorization: Bearer ${SECRET}`],
	["a very long line", `${SECRET} `.repeat(20_000)],
];

describe("a secret in the log is never in the text", () => {
	it.each(HOSTILE)("%s", (_what, hostile) => {
		const lines = [
			hostile,
			`ERROR ${A} - RuntimeError: ${hostile}`,
			`ERROR: ${hostile}`,
			`ERROR: not found: ${hostile}`,
			`ERROR: file or directory not found: ${hostile}`,
			`ERROR: found no collectors for ${hostile}::t.py`,
			`${CONFTEST}E   RuntimeError: ${hostile}`,
			`ImportError while loading conftest '${hostile}/conftest.py'.`,
			`${USAGE}pytest: error: unrecognized arguments: --token=${hostile} ${hostile}`,
			`ERROR: Missing required plugins: ${hostile}`,
			`INTERNALERROR> RuntimeError: ${hostile}`,
		];
		const loads = [
			hostile,
			`RuntimeError: ${hostile} ${NOT_ADDED}`,
			`ModuleNotFoundError: No module named '${hostile}' ${NOT_ADDED}`,
			`ImportError: cannot import name '${hostile}' from '${hostile}' ${NOT_ADDED}`,
		];
		for (const code of [1, 2, 3, 4]) {
			for (const log of lines)
				expect(told({ code, log })).not.toMatch(/hunter/);
			for (const load of loads)
				expect(told({ code, loads: [load] })).not.toMatch(/hunter/);
		}
	});
});
