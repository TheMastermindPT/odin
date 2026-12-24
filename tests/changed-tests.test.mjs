// changed-tests.test.mjs: only a test the slice added or changed stands for a behaviour
// (skills/_shared/changed-tests.mjs). In `odin preflight` an old test whose name matches a
// new behaviour's id is named and left out, unless a Test line or a pin says otherwise; in
// `odin reprove-red` a red that comes only from unchanged tests is uncertain, never
// acceptable. Real temp repositories; a node stand-in writes the runner's report.
//
//   npx vitest run tests/changed-tests.test.mjs

import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { sinceBase } from "../skills/_shared/changed-tests.mjs";
import { repoViews } from "../skills/_shared/repo-view.mjs";
import { unchangedReds } from "../skills/_shared/reprove-unchanged.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import {
	cleanup,
	commitAll,
	drop,
	NODE,
	newRepo,
	put,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

afterEach(cleanup);
const TIMEOUT = scaled(TEST_TIMEOUT);

/** A repository whose base holds `before` and whose candidate adds `after` (a null file
    is deleted). */
const slice = (before, after) => {
	const repo = newRepo();
	put(repo, "README.md", "base\n");
	for (const [path, text] of Object.entries(before)) put(repo, path, text);
	const base = commitAll(repo, "base");
	for (const [path, text] of Object.entries(after))
		text === null ? drop(repo, path) : put(repo, path, text);
	return { repo, base, candidate: commitAll(repo, "candidate") };
};

const contractFile = (lines) => {
	const dir = tempDir();
	put(dir, "b.md", `### Test Contract: s\n\n${lines.join("\n")}\n`);
	return join(dir, "b.md");
};

const preflight = ({ repo, base, candidate }, lines) =>
	runPreflight({
		artifact: contractFile(lines),
		slice: "s",
		base,
		candidate,
		cwd: repo,
	});

const B38 = ["- **Behavior B38**: It rounds."];
const OLD_PY = "def test_b38_old_name():\n    assert 1\n";
const NEW_PY = "\n\ndef test_b38_rounds():\n    assert 2\n";
const OLD_JS = 'it("B38: an old name", () => {});\n';
const NEW_JS = 'it("B38: rounds", () => {});\n';

const testsIn = (result) =>
	result.reprove.map((line) => /--test '?([^']*?)'?(?: --|$)/.exec(line)?.[1]);

describe("odin preflight: the tests found by a behaviour's id", () => {
	it.each([
		["tests/test_a.py", [OLD_PY, NEW_PY], "test_b38_old_name"],
		["tests/a.test.mjs", [OLD_JS, NEW_JS], "B38: an old name"],
	])(
		"an unchanged test in the changed %s is left out and named",
		(path, [old, added], title) => {
			const s = slice({ [path]: old }, { [path]: old + added });
			const result = preflight(s, B38);
			expect(result.findings).toEqual([]);
			expect(testsIn(result)).toHaveLength(1);
			expect(testsIn(result)[0]).toMatch(/rounds$/);
			expect(result.diagnostics).toContain(
				`B38: unchanged since the base, so it does not stand for B38: ${path} :: ${title} (if it should, name its title on a Test line)`,
			);
		},
		TIMEOUT,
	);

	it(
		"only unchanged tests: the behaviour has no test, never a clean preflight",
		() => {
			const s = slice(
				{ "tests/test_a.py": OLD_PY },
				{ "tests/test_a.py": `${OLD_PY}\n\ndef test_b1_x():\n    pass\n` },
			);
			const result = preflight(s, B38);
			expect(result.outcome).toBe("findings");
			expect(result.findings).toEqual(["no-test-line: B38"]);
		},
		TIMEOUT,
	);

	it(
		"a test whose text or decorator changed stands for the behaviour",
		() => {
			const s = slice(
				{ "tests/test_a.py": OLD_PY, "tests/a.test.mjs": OLD_JS },
				{
					"tests/test_a.py": `@pytest.mark.slow\n${OLD_PY}`,
					"tests/a.test.mjs": OLD_JS.replace("{}", "{ go(); }"),
				},
			);
			expect(testsIn(preflight(s, B38)).sort()).toEqual([
				"tests/a.test.mjs::B38: an old name",
				"tests/test_a.py::test_b38_old_name",
			]);
		},
		TIMEOUT,
	);

	it(
		"an old test in a renamed file is still unchanged",
		() => {
			const pad = "# a long enough file for git to see the rename\n".repeat(9);
			const s = slice(
				{ "tests/test_a.py": pad + OLD_PY },
				{ "tests/test_a.py": null, "tests/test_z.py": pad + OLD_PY + NEW_PY },
			);
			expect(testsIn(preflight(s, B38))).toEqual([
				"tests/test_z.py::test_b38_rounds",
			]);
		},
		TIMEOUT,
	);

	it(
		"a Test line, a pin and a refactor pin may stand on an unchanged test",
		() => {
			const s = slice(
				{ "tests/test_a.py": `${OLD_PY}\n\ndef test_b2_p():\n    pass\n` },
				{
					"src/a.py": "X = 1\n",
					"tests/test_a.py": `${OLD_PY}\n\ndef test_b2_p():\n    pass\n\n\nX = 1\n`,
				},
			);
			const result = preflight(s, [
				...B38,
				"  - Test: `test_b38_old_name` in `tests/test_a.py`",
				"- **Behavior B2**: held",
				"  - Expected red: none — refactor pin",
			]);
			expect(result.findings).toEqual([]);
			expect(testsIn(result)).toEqual(["tests/test_a.py::test_b38_old_name"]);
			expect(result.reprovePin.join("\n")).toContain(
				"tests/test_a.py::test_b2_p",
			);
		},
		TIMEOUT,
	);

	it(
		"a file that cannot be read on one side keeps the test, and the run is not clean",
		() => {
			const s = slice(
				{ "tests/a.test.mjs": `${OLD_JS}const broken = (\n` },
				{ "tests/a.test.mjs": OLD_JS },
			);
			const result = preflight(s, B38);
			expect(testsIn(result)).toEqual(["tests/a.test.mjs::B38: an old name"]);
			expect(result.outcome).toBe("partial");
			expect(result.unchecked).toEqual([
				expect.stringMatching(
					/^B38: cannot tell whether .*B38: an old name changed since the base/,
				),
				expect.stringMatching(/^tests\/a\.test\.mjs: ast-grep syntax error/),
			]);
		},
		TIMEOUT,
	);
});

describe("sinceBase", () => {
	const JS_FILE = "tests/a.test.mjs";
	const PY_FILE = "tests/test_a.py";
	const stateOf = ([path, title], before, after) => {
		const s = slice({ [path]: before }, { [path]: after });
		const { candidate } = repoViews(s.repo, s.base, s.candidate);
		return sinceBase(candidate, path, title).state;
	};
	const JS_TEST = [JS_FILE, "B38: r"];
	const PY_TEST = [PY_FILE, "TestR::test_b38_r"];
	const group = (head) =>
		`${head}("g", () => {\n\tit("B38: r", () => {});\n});\n`;
	const method = (head, first = "") =>
		`${head}class TestR:\n${first}    def test_b38_r(self):\n        pass\n`;
	const ROWS = '@pytest.mark.parametrize("n", [1])\n';
	const MARK = '    pytestmark = pytest.mark.parametrize("n", [1])\n\n';
	const more = (text) => text.replace("[1", "[2, 1");

	it.each([
		["a describe.each table", JS_TEST, group("describe.each([1])")],
		["a class decorator's table", PY_TEST, method(ROWS)],
		["a class's pytestmark table", PY_TEST, method("", MARK)],
		["a module's pytestmark table", PY_TEST, `${MARK.trim()}\n${method("")}`],
	])("rows added to %s change the test", (_name, test, before) => {
		expect(stateOf(test, before, more(before))).toBe("changed");
		expect(stateOf(test, before, `${before}\n`)).toBe("unchanged");
	});

	it.each([
		["describe", JS_TEST, group("describe.skip"), group("describe")],
		["class", PY_TEST, method("@pytest.mark.skip\n"), method("")],
	])("a skip taken off its %s changes the test", (_name, test, old, now) => {
		expect(stateOf(test, old, now)).toBe("changed");
	});

	it.each([
		["JS", JS_TEST, group("describe")],
		["Python", PY_TEST, method("")],
	])("a second %s test of the same title is unsure", (_name, test, one) => {
		expect(stateOf(test, one, `${one}\n${one}`)).toBe("unsure");
		expect(stateOf(test, `${one}\n${one}`, one)).toBe("unsure");
	});

	const IT = 'it("B38: r", () => {});';
	const own = (mark) => method("").replace("    def", `    ${mark}\n    def`);
	it.each([
		["describe.each over a variable", JS_TEST, group("describe.each(ROWS)")],
		["describe.each with a spread", JS_TEST, group("describe.each([...R])")],
		["it.each over a variable", JS_TEST, 'it.each(ROWS)("B38: r", () => {});'],
		["a template table", JS_TEST, `it.each\`n\n\${N}\`("B38: r", () => {});`],
		["a for loop", JS_TEST, `for (const n of N) {\n\t${IT}\n}`],
		["a for loop with no braces", JS_TEST, `for (const n of N)\n\t${IT}`],
		[
			"a describe in a loop",
			JS_TEST,
			`for (const n of N) ${group("describe")}`,
		],
		["forEach", JS_TEST, `N.forEach((n) => {\n\t${IT}\n});`],
		[
			"forEach with no braces",
			JS_TEST,
			`[1].forEach((n) => ${IT.slice(0, -1)});`,
		],
		["a class table", PY_TEST, method(ROWS.replace("[1]", "ROWS"))],
		["a function table", PY_TEST, own('@pytest.mark.parametrize("n", ROWS)')],
		["a mark in a variable", PY_TEST, own("@cases")],
		["a pytestmark variable", PY_TEST, `pytestmark = CASES\n${method("")}`],
		[
			"a loop in the class",
			PY_TEST,
			"class TestR:\n    for n in N:\n        def test_b38_r(self):\n            pass\n",
		],
	])("%s is unsure, never unchanged", (_name, test, text) => {
		expect(stateOf(test, text, `${text}\n`)).toBe("unsure");
	});

	it.each([
		[
			"nested describes",
			JS_TEST,
			`describe("o", function () {\n${group("describe")}});`,
		],
		["no semicolons", JS_TEST, `if (a) b()\nsetup()\n${IT}`],
		[
			"a typed literal table",
			["tests/a.test.ts", "B38: r"],
			'it.each<Row>([{ n: 1, s: "a b" }, { n: -1.5, s: null }])("B38: r", () => {});',
		],
		[
			"a literal pytest table",
			PY_TEST,
			own(
				'@pytest.mark.parametrize("n", [pytest.param(1, id="a b"), None])  # why',
			),
		],
	])("%s can still be unchanged", (_name, test, text) => {
		expect(stateOf(test, text, `${text}\n`)).toBe("unchanged");
	});

	it("a file git cannot read is broken with its own message, never unchanged", () => {
		const s = slice(
			{ "tests/test_a.py": OLD_PY },
			{ "tests/test_a.py": OLD_PY + NEW_PY },
		);
		const { candidate } = repoViews(s.repo, s.base, s.candidate);
		const view = {
			...candidate,
			base: { ...candidate.base, sourceOf: () => null },
		};
		expect(() =>
			sinceBase(view, "tests/test_a.py", "test_b38_old_name"),
		).toThrow(
			/changed tests cannot be told: git cannot read tests\/test_a\.py/,
		);
	});

	it("a diff git cannot make is broken with its own message", () => {
		const s = slice({}, { "a.txt": "a\n" });
		expect(() => repoViews(s.repo, "0".repeat(40), s.candidate)).toThrow(
			/changed files cannot be told: git diff failed/,
		);
	});
});

// The runner's stand-in, committed as `run.mjs`: writes `report` where told and exits 1;
// beside the slice's code (`src/done.mjs`) the same cases pass, exit 0.
const RUNNER = `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const [from, to] = process.argv.slice(2);
const isDone = existsSync("src/done.mjs");
const report = readFileSync(from, "utf-8");
writeFileSync(to, isDone ? report.replaceAll('<failure message="no"/>', "") : report);
process.exit(isDone ? 0 : 1);
`;

const failedCase = ([classname, name]) =>
	`<testcase classname="${classname}" name="${name}"><failure message="no"/></testcase>`;
const passedCase = ([classname, name]) =>
	`<testcase classname="${classname}" name="${name}"/>`;

describe("odin reprove-red: a red from unchanged tests", () => {
	const JS = "tests/a.test.mjs";
	const jsSlice = (code = { "src/done.mjs": "export {};\n" }) =>
		slice(
			{ "run.mjs": RUNNER, [JS]: OLD_JS },
			{ [JS]: `${OLD_JS}describe("d", () => {\n\t${NEW_JS}});\n`, ...code },
		);
	const reprove = (s, { failed, passed = [], args = [] }) => {
		const report = join(tempDir(), "report.xml");
		const cases = [...failed.map(failedCase), ...passed.map(passedCase)];
		put(
			report,
			"../report.xml",
			`<testsuites><testsuite>${cases.join("")}</testsuite></testsuites>`,
		);
		const call = [
			"--commit",
			s.candidate,
			"--base",
			s.base,
			...args,
			"--",
			NODE,
			"run.mjs",
			report,
			"{report}",
			"{tests}",
		];
		const res = runOdin(["reprove-red", ...call], s.repo);
		return { status: res.status, env: res.json() };
	};
	const OLD = [JS, "B38: an old name"];
	const NEW = [JS, "d &gt; B38: rounds"];
	const UNCHANGED_RED = [
		["only an unchanged test failed", { failed: [OLD], passed: [NEW] }],
		[
			"the named test is unchanged",
			{ failed: [OLD], args: ["--test", `${JS}::B38: an old name`] },
		],
		[
			"only an unchanged test failed, twice",
			{ failed: [OLD], passed: [NEW], args: ["--repeat", "2"] },
		],
	];
	const expectWhyItDoesNotCount = (env) => {
		expect(env.data.unchanged_red).toEqual([`${JS}::B38: an old name`]);
		expect(env.diagnostics.join("\n")).toContain(
			"unchanged since the base, so its red is not the slice's; it counts only when a Test line names its title (`title` in `file`, not the whole file): ",
		);
	};

	it.each(UNCHANGED_RED)(
		"uncertain, never acceptable: %s",
		(_name, run) => {
			const { status, env } = reprove(jsSlice(), run);
			expect(env.verdict).toBe("uncertain");
			expect(status).toBe(0);
			expectWhyItDoesNotCount(env);
		},
		TIMEOUT,
	);

	it.each(UNCHANGED_RED)(
		"failing on the commit too, it still says why the red does not count: %s",
		(_name, run) => {
			const { status, env } = reprove(jsSlice({}), run);
			expect(env.verdict).toBe("changes-required");
			expect(status).toBe(1);
			expectWhyItDoesNotCount(env);
		},
		TIMEOUT,
	);

	it.each([
		["a changed test failed", { failed: [NEW], passed: [OLD] }],
		["a changed test failed beside an unchanged one", { failed: [OLD, NEW] }],
		["a failure that names no known test", { failed: [OLD, [JS, "other"]] }],
		[
			"the named test is new",
			{ failed: [NEW], args: ["--test", `${JS}::B38: rounds`] },
		],
	])(
		"acceptable as before: %s",
		(_name, run) => {
			const { env } = reprove(jsSlice(), run);
			expect(env.verdict).toBe("acceptable");
			expect(env.data).not.toHaveProperty("unchanged_red");
		},
		TIMEOUT,
	);

	it(
		"an unchanged test the slice's contract names may stand for it",
		() => {
			const s = jsSlice();
			const design = (testLine) =>
				put(
					s.repo,
					".odin/artifacts/designs/d.md",
					`---\nbranch: main\n---\n### Test Contract: s\n\n${[...B38, ...testLine].join("\n")}\n`,
				);
			const run = () =>
				reprove(s, {
					failed: [OLD],
					args: ["--test", `${JS}::B38: an old name`],
				}).env.verdict;
			design([]);
			expect(run()).toBe("uncertain");
			design([`  - Test: \`${JS}\``]);
			expect(run()).toBe("uncertain");
			design([`  - Test: \`B38: an old name\` in \`${JS}\``]);
			expect(run()).toBe("acceptable");
		},
		TIMEOUT,
	);
});

describe("unchangedReds: pytest records", () => {
	const path = "app/tests/test_a.py";
	const OLD =
		"class TestR:\n    def test_b38_old(self, n):\n        assert n\n";
	/** The unchanged reds of a whole run in `app/` whose failed records are `failed`. */
	const redsOf = (failed) => {
		const s = slice({ [path]: OLD }, { [path]: OLD + NEW_PY });
		return unchangedReds({
			outcome: "red",
			view: () => repoViews(s.repo, s.base, s.candidate).candidate,
			prefix: "app",
			named: [],
			results: [],
			records: failed.map(([classname, name]) => ({
				classname,
				name,
				failed: true,
			})),
			python: true,
		});
	};
	const UNCHANGED = ["tests.test_a.TestR", "test_b38_old[1-a]"];

	it("reads the file, class and case id of an unchanged test", () => {
		expect(redsOf([UNCHANGED])).toEqual([`${path}::TestR::test_b38_old`]);
	});

	it.each([
		["a new test failed too", ["tests.test_a", "test_b38_rounds"]],
		["a failure names no known file", ["", "tests.test_z"]],
	])("none when %s", (_name, other) => {
		expect(redsOf([UNCHANGED, other])).toEqual([]);
	});
});
