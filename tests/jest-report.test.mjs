// tests/jest-report.test.mjs — reading a Jest `--json` report (W4f B) into the per-test
// records reprove-red.mjs buckets: `{ classname, name, failed, failure?, skipped }`, the
// same shape its JUnit and Playwright readers give. Jest names each test file by its
// absolute path (`name`), so each is read from the run folder; a test's name is its
// describe titles and its own joined by ` > `, as vitest writes a nested name. A file
// that failed to run (no tests, status failed, a message) is a load record named after
// its file. A report naming no file, or a run error, is broken; a text that is not a
// Jest report throws. The reports are real-shaped: the fields Jest's formatTestResults
// writes for `--json`.

import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	isJestReport,
	parseJestReport,
} from "../skills/_shared/jest-report.mjs";

const RUN = resolve("/scratch/odin-rr-abc/web");

/** One assertion result, as Jest's `--json` writes it. */
const assertion = (ancestorTitles, title, status, failureMessages = []) => ({
	ancestorTitles,
	duration: 3,
	failureDetails: failureMessages.map(() => ({})),
	failureMessages,
	fullName: [...ancestorTitles, title].join(" "),
	invocations: 1,
	location: null,
	numPassingAsserts: 0,
	retryReasons: [],
	status,
	title,
});

/** One test file's result: `path` from the run folder, its assertions. */
const file = (path, assertionResults, { status, message = "" } = {}) => ({
	assertionResults,
	endTime: 2,
	message,
	name: join(RUN, ...path.split("/")),
	startTime: 1,
	status:
		status ??
		(assertionResults.some((a) => a.status === "failed") ? "failed" : "passed"),
	summary: "",
});

/** A whole `--json` report over `testResults`. */
const report = (testResults, extra = {}) =>
	JSON.stringify({
		numFailedTestSuites: 0,
		numFailedTests: 0,
		numPassedTestSuites: 0,
		numPassedTests: 0,
		numPendingTestSuites: 0,
		numPendingTests: 0,
		numRuntimeErrorTestSuites: 0,
		numTodoTests: 0,
		numTotalTestSuites: testResults.length,
		numTotalTests: 0,
		openHandles: [],
		snapshot: {},
		startTime: 1,
		success: false,
		testResults,
		wasInterrupted: false,
		...extra,
	});

const RED =
	"Error: \u001b[2mexpect(\u001b[22mreceived).toBe(expected) // Object.is equality\n\nExpected: 2\nReceived: 1\n    at Object.<anonymous> (tests/cart.test.js:4:15)";

const LOAD =
	"  \u001b[1m● \u001b[22mTest suite failed to run\n\n    Cannot find module '../src/cart' from 'tests/cart.test.js'\n\n    > 1 | const { add } = require(\"../src/cart\");";

describe("isJestReport", () => {
	it("tells a Jest report from Playwright's, JUnit XML and junk", () => {
		expect(isJestReport(report([]))).toBe(true);
		expect(
			isJestReport(JSON.stringify({ config: { rootDir: "/x" }, suites: [] })),
		).toBe(false);
		expect(isJestReport("<testsuites></testsuites>")).toBe(false);
		expect(isJestReport("{ not json")).toBe(false);
	});
});

describe("parseJestReport", () => {
	it("gives one record per test: pass, fail with the first line, skip, nested names", () => {
		const parsed = parseJestReport(
			report([
				file("tests/cart.test.js", [
					assertion([], "B1: adds", "failed", [RED]),
					assertion([], "B2: keeps", "passed"),
					assertion(["cart", "totals"], "B3: nested", "passed"),
					assertion([], "B4: later", "pending"),
					assertion([], "B5: someday", "todo"),
					assertion([], "B6: off", "skipped"),
				]),
			]),
			RUN,
		);
		expect(parsed).toEqual({
			records: [
				{
					classname: "tests/cart.test.js",
					name: "B1: adds",
					failed: true,
					failure:
						"Error: expect(received).toBe(expected) // Object.is equality",
					skipped: false,
				},
				{
					classname: "tests/cart.test.js",
					name: "B2: keeps",
					failed: false,
					skipped: false,
				},
				{
					classname: "tests/cart.test.js",
					name: "cart > totals > B3: nested",
					failed: false,
					skipped: false,
				},
				...["B4: later", "B5: someday", "B6: off"].map((name) => ({
					classname: "tests/cart.test.js",
					name,
					failed: false,
					skipped: true,
				})),
			],
		});
	});

	it("a named test the report lacks has no record (reprove-red reads it not-found)", () => {
		const { records } = parseJestReport(
			report([file("tests/a.test.js", [assertion([], "B1", "passed")])]),
			RUN,
		);
		expect(records.some((r) => r.name === "B9: missing")).toBe(false);
	});

	it("a failed test with no message is failed, its reason left out", () => {
		const { records } = parseJestReport(
			report([file("tests/a.test.js", [assertion([], "B1", "failed", [])])]),
			RUN,
		);
		expect(records).toEqual([
			{
				classname: "tests/a.test.js",
				name: "B1",
				failed: true,
				skipped: false,
			},
		]);
	});

	it("a file that failed to run is a load record named after it, its error line the reason", () => {
		const { records } = parseJestReport(
			report([
				file("tests/cart.test.js", [], { status: "failed", message: LOAD }),
			]),
			RUN,
		);
		expect(records).toEqual([
			{
				classname: "tests/cart.test.js",
				name: "tests/cart.test.js",
				load: true,
				failed: true,
				failure: "Cannot find module '../src/cart' from 'tests/cart.test.js'",
				detail: expect.stringContaining("Test suite failed to run"),
				skipped: false,
			},
		]);
		expect(records[0].detail).not.toContain("\u001b");
	});

	it("a report naming no test file is broken, never a pass", () => {
		expect(parseJestReport(report([]), RUN)).toEqual({
			records: [],
			broken: "jest ran no test file",
		});
	});

	it("a run error is broken, naming it", () => {
		expect(
			parseJestReport(
				report([], { runExecError: { message: "Error: bad config\nmore" } }),
				RUN,
			),
		).toEqual({ records: [], broken: "jest run error: Error: bad config" });
	});

	it.each([
		["not JSON", "{ nope"],
		["no testResults", JSON.stringify({ success: true })],
		[
			"a test with an unknown status",
			report([file("tests/a.test.js", [assertion([], "B1", "weird")])]),
		],
		[
			"a test file with no name",
			JSON.stringify({ testResults: [{ assertionResults: [] }] }),
		],
	])(
		"a malformed report (%s) throws, so reprove-red reads it broken",
		(_why, text) => {
			expect(() => parseJestReport(text, RUN)).toThrow();
		},
	);
});
