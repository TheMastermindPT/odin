// tests/reprove-red-shadow.test.mjs — `--shadow two-sided`: beside today's verdict, a
// second judgement that reads no error text. It runs the same named tests on the
// commit too: red when a test or a load-failing file fails on the base and passes on the
// commit, broken when it fails on both, `passes-on-base` when it passes on the base.
// Today's verdict stays the run line; the shadow adds `shadow:` and `shadow-disagree:`
// lines and a `shadow` key in `odin reprove-red`'s data. Without the flag nothing
// changes. A stand-in runner (`side.mjs`) reads `side.json` from the scratch copy it runs
// in, so the base and the commit each give their own report and exit code.

import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	formatReproveRed,
	ReproveUsageError,
	runReproveRed,
} from "../skills/_shared/reprove-red.mjs";
import {
	cleanup,
	commitAll,
	NODE,
	newRepo,
	put,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";
import {
	collectionReport,
	JS_ID,
	JS_TEST,
	junit,
	MISSING_TOOLS,
	PY_SLICE,
	PY_X,
} from "./fixtures/reprove-red-scenarios.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";

afterEach(cleanup);

// The stand-in runner: `side.json` (in the folder it runs in) says its exit code and the
// report it writes (`{cwd}` filled in, none when null). In a Python run it also writes
// the import guard's one clean record, as the harness recorder does, unless `guard` is
// false. With `breakFrom` and `counter` (a file outside the copy), it counts its runs
// there and, from run `breakFrom` on, writes no report and exits 1.
const SIDE = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
const spec = JSON.parse(readFileSync("side.json", "utf-8"));
let broken = false;
if (spec.counter) {
	const count = (existsSync(spec.counter) ? Number(readFileSync(spec.counter, "utf-8")) : 0) + 1;
	writeFileSync(spec.counter, String(count));
	broken = count >= spec.breakFrom;
}
const report = process.argv.slice(2).find((arg) => arg.startsWith("--junitxml="))?.slice(11);
if (report && spec.report !== null && !broken) writeFileSync(report, spec.report.replaceAll("{cwd}", process.cwd()));
const guard = (process.env.PYTHONPATH ?? "").split(delimiter)[0];
const records = guard ? join(guard, "records") : "";
if (spec.guard && records && existsSync(records)) {
	writeFileSync(join(guard, "root"), "10");
	writeFileSync(join(records, "clean"), "start: 10\\nrole: root\\nppid: 1\\npackage: " + guard + "\\nmodule: " + process.cwd() + "/side.mjs\\nend: 10\\n");
}
process.exit(broken ? 1 : spec.code);
`;

const sideJson = ({ code, report = null, guard = true, ...rest }) =>
	JSON.stringify({ code, report, guard, ...rest });

/** A repository whose base runs as `baseRun` and whose slice commit (adding `slice`)
    runs as `commitRun`; `base` files are committed first. */
const twoSidedRepo = ({ base = {}, slice, baseRun, commitRun }) => {
	const repo = newRepo();
	put(repo, "side.mjs", SIDE);
	put(repo, "side.json", sideJson(baseRun));
	for (const [path, text] of Object.entries(base)) put(repo, path, text);
	commitAll(repo, "base");
	put(repo, "side.json", sideJson(commitRun));
	for (const [path, text] of Object.entries(slice)) put(repo, path, text);
	return { repo, commit: commitAll(repo, "slice") };
};

/** The reprove-red arguments: the shadow flag (unless `shadow` is false), the commit,
    the named tests and the stand-in command. */
const argsOf = (commit, tests, { shadow = true, repeat } = {}) => [
	...(shadow ? ["--shadow", "two-sided"] : []),
	...(repeat === undefined ? [] : ["--repeat", String(repeat)]),
	"--commit",
	commit,
	...tests.flatMap((id) => ["--test", id]),
	"--",
	NODE,
	"side.mjs",
	"--junitxml={report}",
	"{tests}",
];

/** The helper's CLI lines and result for the call. */
const reprove = (repo, args) => {
	const result = runReproveRed({ args, cwd: repo });
	return { result, lines: formatReproveRed(result).trimEnd().split("\n") };
};

const shadowLines = (lines) =>
	lines.filter((line) => /^shadow(-disagree)?: /.test(line));

const PY_PASS = junit('<testcase classname="tests.test_x" name="test_b1_x"/>');
const PY_FILE = "tests/test_x.py";

/** The Python slice whose test imports what the slice adds, its commit run `commitRun`. */
const pyImportSlice = (commitRun) =>
	twoSidedRepo({
		slice: PY_SLICE,
		baseRun: {
			code: 2,
			report: collectionReport(["tests.test_x"], MISSING_TOOLS),
		},
		commitRun,
	});

const FACTS_BASE =
	"from dataclasses import dataclass\n\n\n@dataclass(frozen=True)\nclass Facts:\n    a: int\n";
const FACTS_SLICE =
	"from dataclasses import dataclass\n\n\n@dataclass(frozen=True)\nclass Facts:\n    a: int\n    b: int = 0\n";
const INIT_ERROR =
	"TypeError: Facts.__init__() got an unexpected keyword argument 'b'";

const JS_LOAD_TEXT =
	"Error: Failed to load url ../src/sum.mjs (resolved id: ../src/sum.mjs) in {cwd}/tests/a.test.mjs. Does the file exist?";
const jsCase = (name, body = "") =>
	`<testcase classname="${JS_TEST}" name="${name}">${body}</testcase>`;
const JS_SLICE = {
	"src/sum.mjs": "export const sum = (a, b) => a + b;\n",
	[JS_TEST]:
		'import { sum } from "../src/sum.mjs";\nit("b1 adds", () => sum(1, 2));\n',
};

describe("--shadow two-sided agrees with today's import red", () => {
	it(
		"a Python import of a module the slice adds: red on both judges, no disagreement",
		() => {
			const { repo, commit } = pyImportSlice({ code: 0, report: PY_PASS });
			const { result, lines } = reprove(repo, argsOf(commit, [PY_X]));
			expect(lines.at(-1)).toBe("result: red (import)");
			expect(shadowLines(lines)).toEqual(["shadow: two-sided red"]);
			expect(result.shadow).toEqual([
				expect.objectContaining({
					verdict: "red",
					units: [
						{ unit: PY_X, today: "red", twoSided: "red" },
						{ unit: PY_FILE, today: "red", twoSided: "red" },
					],
				}),
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a TypeError on a keyword the slice adds to a dataclass: red on both judges",
		() => {
			const { repo, commit } = twoSidedRepo({
				base: { "src/facts.py": FACTS_BASE },
				slice: {
					"src/facts.py": FACTS_SLICE,
					[PY_FILE]:
						"from facts import Facts\n\nF = Facts(a=1, b=2)\n\n\ndef test_b1_x():\n    assert F.b == 2\n",
				},
				baseRun: {
					code: 4,
					report: collectionReport(["tests.test_x"], INIT_ERROR),
				},
				commitRun: { code: 0, report: PY_PASS },
			});
			const { lines } = reprove(repo, argsOf(commit, [PY_X]));
			expect(lines.at(-1)).toBe("result: red (import)");
			expect(shadowLines(lines)).toEqual(["shadow: two-sided red"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a Vitest file that cannot load the module the slice adds: red on both judges",
		() => {
			const { repo, commit } = twoSidedRepo({
				slice: JS_SLICE,
				baseRun: {
					code: 1,
					report: junit(
						jsCase(
							JS_TEST,
							`<failure message="${JS_LOAD_TEXT}">trace</failure>`,
						),
					),
				},
				commitRun: { code: 0, report: junit(jsCase("b1 adds")) },
			});
			const { result, lines } = reprove(repo, argsOf(commit, [JS_ID]));
			expect(lines.at(-1)).toBe("result: red (import)");
			expect(shadowLines(lines)).toEqual(["shadow: two-sided red"]);
			expect(result.shadow[0].units).toEqual([
				{ unit: JS_ID, today: "red", twoSided: "red" },
				{ unit: JS_TEST, today: "red", twoSided: "red" },
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("--shadow two-sided when the judges differ or cannot judge", () => {
	it(
		"a test file that fails to load on both sides is broken, and the disagreement is named",
		() => {
			const { repo, commit } = pyImportSlice({
				code: 2,
				report: collectionReport(
					["tests.test_x"],
					"NameError: name 'foo' is not defined",
				),
			});
			const { result, lines } = reprove(repo, argsOf(commit, [PY_X]));
			expect(lines.at(-1)).toBe("result: red (import)");
			expect(shadowLines(lines)).toEqual([
				`shadow: two-sided broken: fails on both sides: ${PY_X}, ${PY_FILE}`,
				`shadow-disagree: ${PY_X} today=red two-sided=broken`,
				`shadow-disagree: ${PY_FILE} today=red two-sided=broken`,
			]);
			expect(result.shadow[0]).toMatchObject({
				verdict: "broken",
				broken: `fails on both sides: ${PY_X}, ${PY_FILE}`,
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a test that passes on the base is passes-on-base on both judges",
		() => {
			const { repo, commit } = twoSidedRepo({
				slice: { [JS_TEST]: 'it("b1 adds", () => {});\n' },
				baseRun: { code: 0, report: junit(jsCase("b1 adds")) },
				commitRun: { code: 0, report: junit(jsCase("b1 adds")) },
			});
			const { lines } = reprove(repo, argsOf(commit, [JS_ID]));
			expect(lines.at(-1)).toBe("result: green");
			expect(shadowLines(lines)).toEqual(["shadow: two-sided passes-on-base"]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a commit-side run that writes no report is broken, never an agreement, and today's verdict stands",
		() => {
			const failed = jsCase(
				"b1 adds",
				'<failure message="expected 5, got 0">trace</failure>',
			);
			const { repo, commit } = twoSidedRepo({
				slice: { [JS_TEST]: 'it("b1 adds", () => {});\n' },
				baseRun: { code: 1, report: junit(failed) },
				commitRun: { code: 1 },
			});
			const { result, lines } = reprove(repo, argsOf(commit, [JS_ID]));
			expect(lines.at(-1)).toBe("result: red");
			expect(shadowLines(lines)).toEqual([
				"shadow: two-sided broken: commit side: report missing",
			]);
			expect(result.shadow[0]).toMatchObject({
				verdict: "broken",
				broken: "commit side: report missing",
				units: [],
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a commit-side Python run whose import guard never ran is broken with that reason",
		() => {
			const { repo, commit } = pyImportSlice({
				code: 0,
				report: PY_PASS,
				guard: false,
			});
			const { lines } = reprove(repo, argsOf(commit, [PY_X]));
			expect(lines.at(-1)).toBe("result: red (import)");
			expect(shadowLines(lines)).toEqual([
				"shadow: two-sided broken: commit side: import guard did not run",
			]);
		},
		TEST_TIMEOUT,
	);
});

const JS_FAILED = jsCase(
	"b1 adds",
	'<failure message="expected 5, got 0">trace</failure>',
);

/** A JS slice whose named test fails on the base, the commit writing `commitReport`. */
const jsFailsOnBase = (commitRun) =>
	twoSidedRepo({
		slice: { [JS_TEST]: 'it("b1 adds", () => {});\n' },
		baseRun: { code: 1, report: junit(JS_FAILED) },
		commitRun,
	});

describe("--shadow two-sided never blames a test for what the commit side did", () => {
	const DISAGREE = [`shadow-disagree: ${JS_ID} today=red two-sided=broken`];
	it.each([
		{
			commitSide: "passed",
			run: { code: 0, report: junit(jsCase("b1 adds")) },
			expected: ["shadow: two-sided red"],
		},
		{
			commitSide: "skipped",
			run: { code: 0, report: junit(jsCase("b1 adds", "<skipped/>")) },
			expected: [
				`shadow: two-sided broken: commit side: ${JS_ID} skipped`,
				...DISAGREE,
			],
		},
		{
			commitSide: "missing",
			run: { code: 0, report: junit(jsCase("b9 other")) },
			expected: [
				`shadow: two-sided broken: commit side: ${JS_ID} not found`,
				...DISAGREE,
			],
		},
		{
			commitSide: "mixed",
			run: { code: 1, report: junit(JS_FAILED + jsCase("b1 adds")) },
			expected: [
				`shadow: two-sided broken: commit side: ${JS_ID} mixed`,
				...DISAGREE,
			],
		},
	])(
		"a named test $commitSide on the commit side",
		({ run, expected }) => {
			const { repo, commit } = jsFailsOnBase(run);
			const { lines } = reprove(repo, argsOf(commit, [JS_ID]));
			expect(lines.at(-1)).toBe("result: red");
			expect(shadowLines(lines)).toEqual(expected);
		},
		TEST_TIMEOUT,
	);

	it(
		"a commit-side report that says its run is broken is broken with that reason",
		() => {
			const { repo, commit } = jsFailsOnBase({
				code: 1,
				report: JSON.stringify({ testResults: [] }),
			});
			const { lines } = reprove(repo, argsOf(commit, [JS_ID]));
			expect(lines.at(-1)).toBe("result: red");
			expect(shadowLines(lines)).toEqual([
				"shadow: two-sided broken: commit side: jest ran no test file",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a base report that says its run is broken makes the shadow broken on the base side",
		() => {
			const { repo, commit } = twoSidedRepo({
				slice: { [JS_TEST]: 'it("b1 adds", () => {});\n' },
				baseRun: { code: 1, report: JSON.stringify({ testResults: [] }) },
				commitRun: { code: 0, report: junit(jsCase("b1 adds")) },
			});
			const { lines } = reprove(repo, argsOf(commit, [JS_ID]));
			expect(lines.at(-1)).toBe("result: broken: jest ran no test file");
			expect(shadowLines(lines)).toEqual([
				"shadow: two-sided broken: base side: jest ran no test file",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a base run that wrote no report but exited non-zero fails on the base, so a passing commit reads red",
		() => {
			const { repo, commit } = twoSidedRepo({
				slice: { [JS_TEST]: 'it("b1 adds", () => {});\n' },
				baseRun: { code: 1 },
				commitRun: { code: 0, report: junit(jsCase("b1 adds")) },
			});
			const { lines } = reprove(repo, argsOf(commit, [JS_ID]));
			expect(lines.at(-1)).toBe("result: red");
			expect(shadowLines(lines)).toEqual([
				"shadow: two-sided red",
				`shadow-disagree: ${JS_ID} today=unknown two-sided=red`,
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a slice with no runner test says so, never an empty shadow",
		() => {
			const { repo, commit } = twoSidedRepo({
				slice: { "src/sum.mjs": "export const x = 1;\n" },
				baseRun: { code: 0 },
				commitRun: { code: 0 },
			});
			const { result, lines } = reprove(repo, argsOf(commit, []));
			expect(lines.at(-1)).toBe("result: no-tests");
			expect(shadowLines(lines)).toEqual([
				"shadow: two-sided unknown: no runner tests",
			]);
			expect(result.shadow).toEqual([
				{
					verdict: "unknown",
					reason: "no runner tests",
					source: "flag",
					units: [],
				},
			]);
			const env = runOdin(["reprove-red", ...argsOf(commit, [])], repo).json();
			expect(env.data.shadow).toEqual([
				{
					verdict: "unknown",
					broken: null,
					reason: "no runner tests",
					source: "flag",
					commit_exit: null,
					commit_log: null,
					units: [],
				},
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("--shadow two-sided on a whole run", () => {
	it(
		"a Python whole run that found no tests (exit 5) is unknown on both judges",
		() => {
			const { repo, commit } = twoSidedRepo({
				slice: { [PY_FILE]: "def test_b1_x():\n    pass\n" },
				baseRun: { code: 5, report: junit("") },
				commitRun: { code: 0, report: PY_PASS },
			});
			const { result, lines } = reprove(repo, argsOf(commit, []));
			expect(lines.at(-1)).toBe("result: no-tests");
			expect(shadowLines(lines)).toEqual(["shadow: two-sided unknown"]);
			expect(result.shadow[0].units).toEqual([
				{ unit: "(whole run)", today: "unknown", twoSided: "unknown" },
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"with no named test and no load failure, judges the whole run by its exit codes",
		() => {
			const failed = jsCase(
				"b1 adds",
				'<failure message="expected 5, got 0">trace</failure>',
			);
			const { repo, commit } = twoSidedRepo({
				slice: { [JS_TEST]: 'it("b1 adds", () => {});\n' },
				baseRun: { code: 1, report: junit(failed) },
				commitRun: { code: 0, report: junit(jsCase("b1 adds")) },
			});
			const { result, lines } = reprove(repo, argsOf(commit, []));
			expect(lines.at(-1)).toBe("result: red");
			expect(shadowLines(lines)).toEqual(["shadow: two-sided red"]);
			expect(result.shadow[0].units).toEqual([
				{ unit: "(whole run)", today: "red", twoSided: "red" },
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("--shadow two-sided with --repeat", () => {
	it(
		"a commit side that breaks only in run 2 gives a tagged broken line for run 2",
		() => {
			const { repo, commit } = pyImportSlice({
				code: 0,
				report: PY_PASS,
				counter: join(tempDir(), "count"),
				breakFrom: 2,
			});
			const { lines } = reprove(repo, argsOf(commit, [PY_X], { repeat: 2 }));
			expect(shadowLines(lines)).toEqual([
				"shadow: repeat 1/2: two-sided red",
				"shadow: repeat 2/2: two-sided broken: commit side: report missing",
			]);
			expect(lines.at(-1)).toBe("result: red (import)");
		},
		TEST_TIMEOUT,
	);

	it(
		"prints one shadow line per run, tagged like the runs",
		() => {
			const { repo, commit } = pyImportSlice({ code: 0, report: PY_PASS });
			const { lines } = reprove(repo, argsOf(commit, [PY_X], { repeat: 2 }));
			expect(shadowLines(lines)).toEqual([
				"shadow: repeat 1/2: two-sided red",
				"shadow: repeat 2/2: two-sided red",
			]);
			expect(lines.at(-1)).toBe("result: red (import)");
		},
		TEST_TIMEOUT,
	);
});

describe("without --shadow two-sided", () => {
	it(
		"prints exactly today's lines, runs no commit side and adds no shadow key",
		() => {
			const { repo, commit } = pyImportSlice({ code: 0, report: PY_PASS });
			const plain = reprove(repo, argsOf(commit, [PY_X], { shadow: false }));
			const commitLog = plain.result.log.replace(/\.log$/, ".commit.log");
			expect(existsSync(commitLog)).toBe(false);
			expect(plain.result).not.toHaveProperty("shadow");
			expect(shadowLines(plain.lines)).toEqual([]);
			const shadowed = reprove(repo, argsOf(commit, [PY_X]));
			expect(existsSync(commitLog)).toBe(true);
			expect(
				shadowed.lines.filter((line) => !/^shadow(-disagree)?: /.test(line)),
			).toEqual(plain.lines);
		},
		TEST_TIMEOUT,
	);

	it(
		"odin reprove-red's data has no shadow key, and with the flag it is in the schema",
		() => {
			const { repo, commit } = pyImportSlice({ code: 0, report: PY_PASS });
			const schema = runOdin(["reprove-red", "--schema"]).json();
			const plain = runOdin(
				["reprove-red", ...argsOf(commit, [PY_X], { shadow: false })],
				repo,
			).json();
			expect(plain.data).not.toHaveProperty("shadow");
			const shadowed = runOdin(
				["reprove-red", ...argsOf(commit, [PY_X])],
				repo,
			).json();
			expect(validate(shadowed, schema)).toEqual([]);
			expect(shadowed.verdict).toBe(plain.verdict);
			expect(shadowed.data.shadow).toEqual([
				{
					verdict: "red",
					broken: null,
					reason: null,
					source: "flag",
					commit_exit: 0,
					commit_log: expect.stringMatching(/\.commit\.log$/),
					units: [
						{ unit: PY_X, today: "red", two_sided: "red" },
						{ unit: PY_FILE, today: "red", two_sided: "red" },
					],
				},
			]);
		},
		TEST_TIMEOUT,
	);
});

describe("--shadow usage", () => {
	it.each([
		[["--shadow", "one-sided"], /--shadow needs two-sided/],
		[["--shadow", "two-sided", "--shadow", "two-sided"], /more than once/],
		[["--shadow", "two-sided", "--expect", "green"], /not with --expect green/],
	])("%j is a usage error", (flags, message) => {
		const call = () =>
			runReproveRed({
				args: [...flags, "--commit", "HEAD", "--", NODE, "x"],
				cwd: newRepo(),
			});
		expect(call).toThrow(ReproveUsageError);
		expect(call).toThrow(message);
	});
});

describe("reprove.shadow in .odin/config.json", () => {
	/** The Python import-red slice with `.odin/config.json` holding `reprove`. */
	const configured = (reprove) => {
		const slice = pyImportSlice({ code: 0, report: PY_PASS });
		put(
			slice.repo,
			".odin/config.json",
			JSON.stringify({ version: 1, reprove }),
		);
		return slice;
	};

	it(
		"two-sided turns the shadow on without the flag, its lines saying so",
		() => {
			const { repo, commit } = configured({ shadow: "two-sided" });
			const args = argsOf(commit, [PY_X], { shadow: false });
			const { result, lines } = reprove(repo, args);
			expect(lines.at(-1)).toBe("result: red (import)");
			expect(shadowLines(lines)).toEqual([
				"shadow: two-sided red (from config)",
			]);
			expect(result.shadow[0]).toMatchObject({
				verdict: "red",
				source: "config",
			});
			const env = runOdin(["reprove-red", ...args], repo).json();
			expect(
				validate(env, runOdin(["reprove-red", "--schema"]).json()),
			).toEqual([]);
			expect(env.data.shadow[0]).toMatchObject({
				verdict: "red",
				source: "config",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"an explicit flag wins over the key: its lines carry no config note",
		() => {
			const { repo, commit } = configured({ shadow: "two-sided" });
			const { result, lines } = reprove(repo, argsOf(commit, [PY_X]));
			expect(shadowLines(lines)).toEqual(["shadow: two-sided red"]);
			expect(result.shadow[0].source).toBe("flag");
		},
		TEST_TIMEOUT,
	);

	it(
		"an unknown value is a broken call, never silently off",
		() => {
			const { repo, commit } = configured({ shadow: "on" });
			expect(() =>
				reprove(repo, argsOf(commit, [PY_X], { shadow: false })),
			).toThrow('reprove.shadow must be two-sided, got "on"');
		},
		TEST_TIMEOUT,
	);

	it(
		"a refactor pin (--expect green) is never shadowed by the key",
		() => {
			const { repo, commit } = configured({ shadow: "two-sided" });
			const { result, lines } = reprove(repo, [
				"--expect",
				"green",
				...argsOf(commit, [PY_X], { shadow: false }),
			]);
			expect(shadowLines(lines)).toEqual([]);
			expect(result).not.toHaveProperty("shadow");
		},
		TEST_TIMEOUT,
	);
});
