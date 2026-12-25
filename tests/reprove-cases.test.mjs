// tests/reprove-cases.test.mjs: how the cases of one named test are read from a report
// (skills/_shared/reprove-cases.mjs), and how the runs of a `--repeat` join them.

import { describe, expect, it } from "vitest";
import { parseJestReport } from "../skills/_shared/jest-report.mjs";
import { casesOf, splitOf } from "../skills/_shared/reprove-cases.mjs";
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
			red: [],
			why: expect.stringMatching(/different tests: .*TestY::test_n\[1\]/),
		});
		const plain = [ran(A, "test_n"), ran(A, "test_n[1]", "failed")];
		expect(split(plain, py("test_n"))).toMatchObject({
			red: [],
			why: expect.stringMatching(/different tests/),
		});
	});

	it("a skipped row proves nothing, and the red pytest case is named as a Test line takes it", () => {
		const list = [
			ran(`${A}.TestX`, "test_n[1]", "skipped"),
			ran(`${A}.TestX`, "test_n[2]", "failed"),
		];
		expect(split(list, py("test_n"))).toEqual({
			red: [],
			total: 2,
			why: "skipped at the base: tests/test_a.py::TestX::test_n[1]; make every case run there; or name the red case on the Test line, `TestX::test_n[2]`, and the developer approves the contract again",
		});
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
			total: 2,
			why: null,
		});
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
});
