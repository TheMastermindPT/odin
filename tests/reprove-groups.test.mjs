// tests/reprove-groups.test.mjs: which red-proof calls become one
// (skills/_shared/reprove-groups.mjs). Only calls that would make the very same run are
// joined: the tests of one JavaScript file, with everything else in the call alike.

import { describe, expect, it } from "vitest";
import { groupedLines, MAX_LINE } from "../skills/_shared/reprove-groups.mjs";
import { shellLine, shellWords } from "../skills/_shared/shell-word.mjs";

const VITEST = [
	"--link",
	"node_modules",
	"--",
	"node",
	"node_modules/vitest/vitest.mjs",
	"run",
	"--reporter=junit",
	"--outputFile={report}",
	"{tests}",
];
const PYTEST = [
	"--link",
	".venv",
	"--",
	".venv/bin/python",
	"-m",
	"pytest",
	"--junitxml={report}",
	"{tests}",
];
const REVISIONS = ["--commit", "c1", "--base", "b1"];

const call = (test, { lead = REVISIONS, tail = VITEST } = {}) =>
	shellLine([...lead, "--test", test, ...tail]);

const testsIn = (line) =>
	shellWords(line).flatMap((word, at, words) =>
		words[at - 1] === "--test" ? [word] : [],
	);

describe("groupedLines", () => {
	it("joins the tests of one JavaScript file, each other word kept once", () => {
		const lines = ["a", "b", "c"].map((t) => call(`tests/x.test.ts::${t}`));
		expect(groupedLines(lines)).toEqual([
			shellLine([
				...REVISIONS,
				"--test",
				"tests/x.test.ts::a",
				"--test",
				"tests/x.test.ts::b",
				"--test",
				"tests/x.test.ts::c",
				...VITEST,
			]),
		]);
	});

	it("keeps the place of each group's first call, with others between", () => {
		const lines = ["x::a", "y::a", "x::b"].map((t) =>
			call(`tests/${t.replace("::", ".test.ts::")}`),
		);
		expect(groupedLines(lines).map(testsIn)).toEqual([
			["tests/x.test.ts::a", "tests/x.test.ts::b"],
			["tests/y.test.ts::a"],
		]);
	});

	it.each([
		["the base", { lead: ["--commit", "c1", "--base", "b2"] }],
		["the commit", { lead: ["--commit", "c2", "--base", "b1"] }],
		["a pin beside a red", { lead: ["--expect", "green", ...REVISIONS] }],
		["the slice", { lead: ["--slice", "s2", ...REVISIONS] }],
		["the run folder", { tail: ["--in", "web", ...VITEST] }],
		["a support file", { tail: ["--support", "tests/help.ts", ...VITEST] }],
		["a variable", { tail: ["--env", "A=1", ...VITEST] }],
		["the time limit", { tail: ["--timeout", "9", ...VITEST] }],
		["the repeats", { lead: ["--repeat", "2", ...REVISIONS] }],
		["the runner's arguments", { tail: [...VITEST, "--retry=0"] }],
	])("does not join calls that differ in %s", (_, other) => {
		const lines = [
			call("tests/x.test.ts::a"),
			call("tests/x.test.ts::b", other),
		];
		expect(groupedLines(lines)).toEqual(lines);
	});

	it("never joins two files: they would run beside each other", () => {
		const lines = [call("tests/x.test.ts::a"), call("tests/y.test.ts::a")];
		expect(groupedLines(lines)).toEqual(lines);
	});

	it("never joins pytest tests: each of them runs alone today", () => {
		const lines = ["test_a", "test_b"].map((t) =>
			call(`tests/test_x.py::${t}`, { tail: PYTEST }),
		);
		expect(groupedLines(lines)).toEqual(lines);
	});

	it("leaves a call with no runner, or for whole files, as it is", () => {
		const lines = [
			call("tests/x.test.ts::a", { tail: [] }),
			call("tests/x.test.ts::b", { tail: [] }),
			shellLine([...REVISIONS, "--language", "other", ...VITEST]),
		];
		expect(groupedLines(lines)).toEqual(lines);
	});

	it("does not read a --test of the runner's own as a named test", () => {
		const tail = ["--", "node", "run.mjs", "--test", "{tests}", "{report}"];
		const lines = ["a", "b"].map((t) => call(`x.test.ts::${t}`, { tail }));
		expect(groupedLines(lines)).toEqual([
			shellLine([
				...REVISIONS,
				...["--test", "x.test.ts::a", "--test", "x.test.ts::b"],
				...tail,
			]),
		]);
	});

	it("names a test once when two behaviors have it", () => {
		const line = call("tests/x.test.ts::a");
		expect(groupedLines([line, line])).toEqual([line]);
	});

	it("keeps quotes, brackets, spaces, placeholders and non-ASCII letters", () => {
		const titles = [
			`B1: it's "quoted" [a] (b)`,
			"B2: ação é única 日本",
			"B3: adds %s and $name to ${kind}",
			"B4: a\\b `c` & | > * ?",
			"B5: a::b -- c",
		].map((t) => `tests/x.test.ts::${t}`);
		const [line, ...more] = groupedLines(titles.map((t) => call(t)));
		expect(more).toEqual([]);
		expect(testsIn(line)).toEqual(titles);
	});

	it("splits a group before its line is too long for Windows", () => {
		const titles = Array.from(
			{ length: 90 },
			(_, i) => `tests/x.test.ts::B${i}: ${"it's long ".repeat(15)}`,
		);
		const lines = groupedLines(titles.map((t) => call(t)));
		expect(lines.length).toBeGreaterThan(1);
		expect(lines.length).toBeLessThan(10);
		expect(Math.max(...lines.map((l) => l.length))).toBeLessThanOrEqual(
			MAX_LINE,
		);
		expect(lines.flatMap(testsIn)).toEqual(titles);
	});

	it("still prints a test whose own line is over the limit", () => {
		const long = call(`tests/x.test.ts::${"y".repeat(MAX_LINE)}`);
		const short = call("tests/x.test.ts::a");
		expect(groupedLines([short, long, short])).toEqual([short, long]);
	});
});
