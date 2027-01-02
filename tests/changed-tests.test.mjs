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
import { testFacts } from "../skills/_shared/facts/test-facts.mjs";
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
import { itPython } from "./helpers/real-python.mjs";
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
		"an unchanged it.each over a constant of its file is left out, no red owed (odin#132)",
		() => {
			const old =
				'const ROW = { n: 1 };\nit.each([ROW])("B38: old $n", () => {});\n';
			const s = slice(
				{ "tests/a.test.mjs": old },
				{ "tests/a.test.mjs": old + NEW_JS },
			);
			const result = preflight(s, B38);
			expect(result.unchecked).toEqual([]);
			expect(testsIn(result)).toEqual(["tests/a.test.mjs::B38: rounds"]);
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

	// A table that names constants of its own file (odin#132), read with no repository.
	const toldFrom = ([path, title], before, after) => {
		const facts = testFacts({ root: tempDir() });
		const view = (text) => ({
			tree: new Set([path]),
			sourceOf: () => text,
			facts,
		});
		return sinceBase({ ...view(after), base: view(before) }, path, title).state;
	};
	const EACH = 'it.each(ROWS)("B38: r", () => {});';
	const PY_ROWS =
		'@pytest.mark.parametrize("n", ROWS)\ndef test_b38_r(n):\n    assert n\n';
	const PY_FN = [PY_FILE, "test_b38_r"];
	const PY_HEAD = "import pytest\n\n";
	const expectCompared = (test, text, added) => {
		expect(toldFrom(test, text, `${text}${added}`)).toBe("unchanged");
		const other = text.replace("[1]", "[1, 2]");
		expect(toldFrom(test, text, other)).toBe("changed");
	};

	it.each([
		["a constant", `const ROWS = [1];\n${EACH}`],
		["one below it", `describe("g", () => { ${EACH} });\nconst ROWS = [1];`],
		["a spread", `const ROWS = [1];\n${EACH.replace("ROWS", "[...ROWS, 0]")}`],
		[
			"a tagged one",
			`const ROWS = [1];\nit.each\`n\n\${ROWS}\`("B38: r", fn);`,
		],
		["a describe's", `const ROWS = [1];\n${group("describe.each(ROWS)")}`],
		["a name it uses", `const N = [1];\nconst ROWS = [...N];\n${EACH}`],
		[
			"one other tests read",
			`const ROWS = [1];\nit.each(ROWS)("b", fn);\nit("c", () => { expect(go(ROWS)).toBe(ROWS[0]); });\n${EACH}`,
		],
	])(
		"a JS table over constants, %s: the same text is unchanged, another is changed",
		(_name, text) => {
			expectCompared(JS_TEST, text, '\nit("B39: new", fn);\n');
			expectCompared(["tests/a.test.ts", "B38: r"], text, "\n");
		},
		TIMEOUT,
	);

	it.each([
		["imported", 'import { ROWS } from "./rows.mjs";'],
		["a dynamic import", 'const ROWS = (await import("./rows.mjs")).default;'],
		["built from an import", 'import { N } from "./n.mjs";\nconst ROWS = [N];'],
		["built from a global", "const ROWS = [Date.now()];"],
		["a let", "let ROWS = [1];\nROWS = [2];"],
		["pushed to", "const ROWS = [1];\nROWS.push(2);"],
		["assigned into", "const ROWS = [{ n: 1 }];\nROWS[0].n = 2;"],
		["deleted from", "const ROWS = [{ n: 1 }];\ndelete ROWS[0].n;"],
		[
			"changed in a test",
			'const ROWS = [{}];\nit("c", () => { ROWS[0].n++; });',
		],
		["changed in a hook", "const ROWS = [{}];\nbeforeEach(() => fill(ROWS));"],
		["handed to a call", "const ROWS = [1];\nfillRows(ROWS);"],
		[
			"changed through another",
			"const ROWS = [1];\nconst B = ROWS;\nB.push(2);",
		],
		[
			"hidden",
			"const ROWS = [1];\ndescribe('g', () => { const ROWS = go(); });",
		],
		["taken apart", "const { ROWS } = make();"],
	])(
		"a JS table over a name that is %s stays unsure",
		(_name, head) => {
			const text = `${head}\n${EACH}\n`;
			expect(toldFrom(JS_TEST, text, `${text}\n`)).toBe("unsure");
		},
		TIMEOUT,
	);

	it("a function in a JS table is read too: what it names may have changed", () => {
		const text =
			'import { N } from "./n.mjs";\nit.each([() => N])("B38: r", fn);\n';
		expect(toldFrom(JS_TEST, text, `${text}\n`)).toBe("unsure");
		const own = text.replace(/^.*\n/, "const N = [1];\n");
		expectCompared(JS_TEST, own, "\n");
	});

	it("a told table does not hide the loop that makes the test", () => {
		const text = `const ROWS = [1];\nfor (const n of N) ${EACH}\n`;
		expect(toldFrom(JS_TEST, text, `${text}\n`)).toBe("unsure");
	});

	for (const [name, head] of [
		["a variable", "ROWS = [1]\n"],
		["a typed one", "ROWS: list[int] = [1]\n"],
		["a name it uses", "N = [1]\nROWS = [*N, pytest.param(2, id='b')]\n"],
		[
			"one other tests read",
			"ROWS = [1]\ndef test_x():\n    assert go(ROWS)\n",
		],
	])
		itPython(
			`a pytest table over variables, ${name}: the same text is unchanged, another is changed`,
			() =>
				expectCompared(
					PY_FN,
					`${PY_HEAD}${head}${PY_ROWS}`,
					"\ndef test_b39_new():\n    pass\n",
				),
			TIMEOUT,
		);

	itPython(
		"a pytest mark held in a variable is followed too",
		() => {
			const held =
				'N = [1]\ncases = pytest.mark.parametrize("n", N)\n\n@cases\n';
			const text = `${PY_HEAD}${held}def test_b38_r(n):\n    assert n\n`;
			expectCompared(PY_FN, text, "\n");
		},
		TIMEOUT,
	);

	for (const [name, head] of [
		["imported", "from rows import ROWS\n"],
		["under a star import", "ROWS = [1]\nfrom rows import *\n"],
		["built from an import", "from n import N\nROWS = [N]\n"],
		["set again", "ROWS = [1]\nROWS = [2]\n"],
		["set with another", "ROWS = B = [1]\nB.append(2)\n"],
		["added to", "ROWS = [1]\nROWS += [2]\n"],
		["appended to", "ROWS = [1]\nROWS.append(2)\n"],
		["assigned into", "ROWS = [[1]]\nROWS[0][0] = 2\n"],
		["deleted from", "ROWS = [1]\ndel ROWS[0]\n"],
		["changed in a test", "ROWS = [1]\ndef test_x():\n    ROWS.append(2)\n"],
		["handed to a call", "ROWS = [1]\nfill(ROWS)\n"],
		["changed through another", "ROWS = [1]\nB = ROWS\nB.append(2)\n"],
		[
			"set in a function",
			"ROWS = [1]\ndef f():\n    global ROWS\n    ROWS = []\n",
		],
		["set in a block", "if go():\n    ROWS = [1]\n"],
		["looped over", "ROWS = [[1]]\nfor r in ROWS:\n    r.append(2)\n"],
	])
		itPython(
			`a pytest table over a name that is ${name} stays unsure`,
			() => {
				const text = `${PY_HEAD}${head}\n${PY_ROWS}`;
				expect(toldFrom(PY_FN, text, `${text}\n`)).toBe("unsure");
			},
			TIMEOUT,
		);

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
