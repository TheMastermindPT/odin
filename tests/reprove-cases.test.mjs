// tests/reprove-cases.test.mjs: how the cases of one named test are read from a report
// (skills/_shared/reprove-cases.mjs), and how the runs of a `--repeat` join them.

import { describe, expect, it } from "vitest";
import { testFacts } from "../skills/_shared/facts/test-facts.mjs";
import { parseJestReport } from "../skills/_shared/jest-report.mjs";
import {
	casesOf,
	otherTestOf,
	splitOf,
} from "../skills/_shared/reprove-cases.mjs";
import { repeated } from "../skills/_shared/reprove-repeat.mjs";

const JS = "tests/a.test.mjs";

describe("the cases of one test in a report", () => {
	const ran = (classname, name, outcome = "passed") => ({
		classname,
		name,
		failed: outcome === "failed",
		skipped: outcome === "skipped",
	});
	const py = (name, topPath) => ({
		path: "tests/test_a.py",
		name,
		...(topPath ? { topPath } : {}),
	});
	const A = "tests.test_a";
	const split = (records, test) => splitOf(casesOf(records, test));

	it("counts the red cases that are surely its own, and keeps the doubted ones apart", () => {
		const list = [
			ran(JS, "takes a"),
			ran(JS, "takes b", "failed"),
			ran(JS, "takes c", "failed"),
		];
		const cases = casesOf(list, { path: JS, name: "takes %s" });
		const other = ({ title }) =>
			title === "takes c" ? { what: "may be another" } : undefined;
		expect(splitOf(cases, other)).toMatchObject({
			red: [{ id: `${JS}::takes b` }],
			unsure: [{ id: `${JS}::takes c` }],
			why: null,
		});
	});

	it("reads pytest rows by file, class and function, never a longer name", () => {
		const list = [
			ran(`${A}.TestX`, "test_n[1]"),
			ran(`${A}.TestX`, "test_n[2]", "failed"),
			ran(`${A}.TestX`, "test_n_more[1]", "failed"),
			ran(`${A}.TestY`, "test_n[9]", "failed"),
			ran("tests.test_ab.TestX", "test_n[8]", "failed"),
		];
		expect(split(list, py("TestX::test_n"))).toEqual({
			red: [{ id: "tests/test_a.py::TestX::test_n[2]" }],
			unsure: [],
			skipped: [],
			total: 2,
			why: null,
		});
	});

	it("never joins the methods of two classes, or a function with a table", () => {
		const twoClasses = [
			ran(`${A}.TestX`, "test_n[1]"),
			ran(`${A}.TestY`, "test_n[1]", "failed"),
		];
		expect(split(twoClasses, py("test_n"))).toMatchObject({
			why: expect.stringMatching(/different tests: .*TestY::test_n\[1\]/),
		});
		const plain = [ran(A, "test_n"), ran(A, "test_n[1]", "failed")];
		expect(split(plain, py("test_n"))).toMatchObject({
			why: expect.stringMatching(/different tests/),
		});
	});

	it("a skipped row proves nothing, and the red pytest case is named as a Test line takes it", () => {
		const list = [
			ran(`${A}.TestX`, "test_n[1]", "skipped"),
			ran(`${A}.TestX`, "test_n[2]", "failed"),
		];
		expect(split(list, py("test_n"))).toEqual({
			red: [{ id: "tests/test_a.py::TestX::test_n[2]" }],
			unsure: [],
			skipped: ["tests/test_a.py::TestX::test_n[1]"],
			total: 2,
			why: "skipped at the base: tests/test_a.py::TestX::test_n[1]. To go on: make every case run there; or name the red case on the Test line, `TestX::test_n[2]`, and the developer approves the contract again",
		});
	});

	it("gives every reason, the one about the red case first, then each way on", () => {
		const list = [
			ran(JS, "one > takes a", "skipped"),
			ran(JS, "one > takes b"),
			ran(JS, "two > takes c", "failed"),
		];
		const cases = casesOf(list, { path: JS, name: "takes %s" });
		const other = () => ({ what: "c may be another test's", way: "rename" });
		const { why } = splitOf(cases, other);
		expect(why).toMatch(
			/^c may be another test's; its results stand in different describes.*; skipped at the base: \S*one > takes a\. To go on: rename; .*; make every case run there$/,
		);
		expect(why.split(". To go on: ")).toHaveLength(2);
	});

	it("names a case by the path the test was given with", () => {
		const list = [ran(A, "test_n[1]"), ran(A, "test_n[2]", "failed")];
		expect(split(list, py("test_n", "app/tests/test_a.py")).red).toEqual([
			{ id: "app/tests/test_a.py::test_n[2]" },
		]);
	});

	it("reads the rows of a Jest table under its describe", () => {
		const status = (title, state) => ({
			ancestorTitles: ["kinds"],
			title,
			status: state,
			failureMessages: state === "failed" ? ["Error: no kind"] : [],
		});
		const { records } = parseJestReport(
			JSON.stringify({
				testResults: [
					{
						name: JS,
						status: "failed",
						assertionResults: [
							status("B1: takes a", "passed"),
							status("B1: takes c", "failed"),
						],
					},
				],
			}),
			process.cwd(),
		);
		expect(split(records, { path: JS, name: "B1: takes %s" })).toEqual({
			red: [{ id: `${JS}::kinds > B1: takes c`, reason: "Error: no kind" }],
			unsure: [],
			skipped: [],
			total: 2,
			why: null,
		});
	});
});

describe("whether a red case may be another test's", () => {
	const facts = testFacts({ root: process.cwd() });
	/** Why the case `title` under the describes `place` may be another test's than `wanted`
	    in a file of `source`, or undefined. */
	const doubt = (source, { wanted = "takes %s", title, place = "" }) =>
		otherTestOf(
			{ facts, sourceOf: () => source },
			JS,
			wanted,
		)({
			id: `${JS}::${place}${title}`,
			title,
			place,
		})?.what;
	const TABLE = 'it.each([["a"], ["b"]])("takes %s", () => {});\n';
	const NAMED = 'it.each([{ name: "a" }])("$name", () => {});\n';
	const FIXTURE = "const dbTest = it.extend({});\n";

	it.each([
		[
			"a test called by a name of its own beside a title that is all placeholder",
			`${FIXTURE}${NAMED}dbTest("creates a user", () => {});\n`,
			{ wanted: "$name", title: "creates a user" },
		],
		[
			"one whose title is a template",
			`${FIXTURE}${NAMED}dbTest(\`creates \${who}\`, () => {});\n`,
			{ wanted: "$name", title: "creates a user" },
		],
		[
			"a table called by a name of its own",
			`${TABLE}slowTest.for([["c"]])("takes %s twice", () => {});\n`,
			{ title: "takes c twice" },
		],
		[
			"one whose title cannot be read",
			`${FIXTURE}${TABLE}dbTest(TITLE, () => {});\n`,
			{ title: "takes c" },
		],
		[
			"a title that ends in a mark Odin has no value for",
			`${TABLE}it.each(["x"])("takes case %$", () => {});\n`,
			{ title: "takes case 1" },
		],
		[
			"a title with a positional mark",
			`${TABLE}it.each([["x"]])("takes item $0", () => {});\n`,
			{ title: "takes item x" },
		],
		[
			"a title whose value is empty",
			`${TABLE}it.each([""])("takes a file%s", () => {});\n`,
			{ title: "takes a file" },
		],
		[
			"a title written with escapes",
			`${TABLE}it("t\\x61kes\\n\\u0063", () => {});\nit("t\\u{61}kes d", () => {});\n`,
			{ title: "takes c" },
		],
		[
			"a describe with such a mark",
			`describe("kinds", () => {\n${TABLE}});\ndescribe.each(["x"])("kinds%$", () => {\n\tit("takes c", () => {});\n});\n`,
			{ title: "takes c", place: "kinds > " },
		],
	])("%s is a doubt, by its title", (_name, source, asked) => {
		expect(doubt(source, asked)).toMatch(/another test's/);
	});

	it.each([
		[
			"a call in a loop with a title and a body from a variable",
			`${FIXTURE}${TABLE}for (const c of CASES) dbTest(c.title, c.run);\n`,
			{ title: "takes c" },
		],
		[
			"one whose body another call makes",
			`${FIXTURE}${TABLE}for (const c of CASES) dbTest(c.title, withDb(body));\n`,
			{ title: "takes c" },
		],
		[
			"the same call in the arrow function of a loop call",
			`${FIXTURE}${TABLE}CASES.forEach((c) => dbTest(c.title, c.run));\n`,
			{ title: "takes c" },
		],
		[
			"the same call as the whole body of a describe",
			`${TABLE}describe("k", () => dbTest(TITLE, run));\n`,
			{ title: "takes c", place: "k > " },
		],
		[
			"a call that is waited for",
			`${TABLE}await dbTest(TITLE, run);\n`,
			{ title: "takes c" },
		],
		[
			"a method of an unknown object",
			`${TABLE}suite.add(c.title, c.run);\n`,
			{ title: "takes c" },
		],
		[
			"an unknown part on a known name, its title unreadable",
			`${TABLE}for (const c of CASES) it.custom(c.title, c.run);\n`,
			{ title: "takes c" },
		],
		[
			"a common word with a written title",
			`${TABLE}suite.add("takes c", run);\n`,
			{ title: "takes c" },
		],
		[
			"Node's own test under another name",
			`import { test as check } from "node:test";\n${TABLE}check(TITLE, run);\n`,
			{ title: "takes c" },
		],
		[
			"a known test in a function another describe holds and hands out",
			`describe("other", () => {\n\tshared.run = () => {\n\t\tit("takes c", () => {});\n\t};\n});\ndescribe("kinds", () => {\n${TABLE}});\n`,
			{ title: "takes c", place: "kinds > " },
		],
		[
			"a call in a wrapper that groups tests",
			`${TABLE}withDb(() => {\n\tdbTest("takes c", run);\n});\n`,
			{ title: "takes c" },
		],
		[
			"a known test in the same describe",
			`describe("kinds", () => {\n${TABLE}it("takes c", () => {});\n});\n`,
			{ title: "takes c", place: "kinds > " },
		],
		[
			"a known test in a function, which any describe may call",
			`const shared = () => {\n\tit("takes c", () => {});\n};\ndescribe("kinds", () => {\n${TABLE}shared();\n});\n`,
			{ title: "takes c", place: "kinds > " },
		],
		[
			"a computed title in the same describe",
			`${TABLE}it(TITLE, () => {});\n`,
			{ title: "takes c" },
		],
		[
			"the same title twice in one describe",
			`describe("kinds", () => {\n${TABLE}${TABLE}});\n`,
			{ title: "takes c", place: "kinds > " },
		],
	])("%s is a doubt", (_name, source, asked) => {
		expect(doubt(source, asked)).toMatch(/another test's|more than once/);
	});

	it.each([
		[
			"a test of another describe",
			`describe("takes", () => {\n${TABLE}});\ndescribe("other", () => {\n\tit("takes c", () => {});\n\tit(TITLE, () => {});\n${TABLE}});\n`,
			{ title: "takes c", place: "takes > " },
		],
		[
			"a loop of another describe",
			`describe("takes", () => {\n${TABLE}});\ndescribe("other", () => {\n\tfor (const one of ALL) it(one.title, () => {});\n});\n`,
			{ title: "takes c", place: "takes > " },
		],
		[
			"a title whose plain text differs around its marks",
			`${TABLE}it.each([["x"]])("gives %$ back", () => {});\nit.each([["x"]])("takes $0 back", () => {});\n`,
			{ title: "takes c" },
		],
		[
			"a call of another title",
			`${FIXTURE}${TABLE}dbTest("creates a user", () => {});\n`,
			{ title: "takes c" },
		],
		[
			"a call whose value is used",
			`const x = make(a, b);\nconst list = [make(a, b)];\nuse(make(a, b));\n${TABLE}`,
			{ title: "takes c" },
		],
		[
			"a call in a helper function",
			`function put(a, b) {\n\twrite(a, b);\n}\nconst keep = (a, b) => {\n\twrite(a, b);\n};\n${TABLE}`,
			{ title: "takes c" },
		],
		[
			"another title or text with an escape in it",
			`${TABLE}it("gives \\u0063\\n", () => {});\nadd("a\\nb");\n`,
			{ title: "takes c" },
		],
		[
			"a call of a Node module or a built-in object",
			`import fs, { rmSync as drop } from "node:fs";\nimport * as path from "path";\nconst { spawnSync } = require("child_process");\nfs.cpSync(a, b);\ndrop(a, b);\npath.join(a, b);\nspawnSync(a, b);\nconsole.log(a, b);\nObject.assign(a, b);\nexpect(a).toBe(b, c);\nsetTimeout(a, b);\n${TABLE}`,
			{ title: "takes c" },
		],
		[
			"a call in a hook, a mock or a test",
			`test.use(a, b);\ntest.step(NAME, run);\nvi.mock(MODULE, () => ({}));\nbeforeEach(() => {\n\tserver.on(EVENT, () => {});\n});\nROWS.forEach((row) => {});\nit("other", () => {\n\tserver.on(EVENT, () => {});\n});\n${TABLE}`,
			{ title: "takes c" },
		],
	])("%s is none", (_name, source, asked) => {
		expect(doubt(source, asked)).toBeUndefined();
	});
});

describe("--repeat and the red cases", () => {
	/** One run whose table has the red cases `red`. */
	const run = (red) => ({
		outcome: "red",
		exit: 1,
		log: "l",
		report: "r",
		tests: [
			{
				id: "t",
				bucket: "mixed",
				split: { red: red.map((id) => ({ id })), total: 3, why: null },
			},
		],
		loadErrors: [],
		diagnostics: [],
		unchangedRed: [],
	});
	/** The test of a `--repeat` whose runs had the red cases `reds`. */
	const repeatOf = (...reds) => {
		const runs = reds.map(run);
		return repeated(reds.length, () => runs.shift()).tests[0];
	};

	it("the same case red in every run stays a red case", () => {
		expect(repeatOf(["c"], ["c"])).toMatchObject({
			bucket: "mixed",
			split: { red: [{ id: "c" }] },
		});
	});

	it("a case red in some runs only makes the test flaky", () => {
		const joined = repeatOf(["c"], ["a", "c"]);
		expect(joined).toMatchObject({
			bucket: "flaky",
			reason: "other cases were red in each of 2 runs: c | a, c",
		});
		expect(joined.split).toBeUndefined();
	});

	it("cases that differ are flaky also when they could not count", () => {
		const other = (id) => {
			const one = run([id]);
			one.tests[0].split.why = "two describes";
			return one;
		};
		const runs = [other("a"), other("c")];
		expect(repeated(2, () => runs.shift()).tests[0].bucket).toBe("flaky");
	});

	it("a run with a red case counts as red beside a run that passed", () => {
		const passed = run([]);
		passed.tests = [{ id: "t", bucket: "passed" }];
		const runs = [run(["c"]), passed];
		expect(repeated(2, () => runs.shift()).tests[0]).toMatchObject({
			bucket: "flaky",
			reason: "red in 1/2 runs: mixed, passed",
		});
	});
});
