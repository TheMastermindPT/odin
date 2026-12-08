// jest-report.mjs — reads a Jest `--json` report (written to `--outputFile`) into the
// per-test records reprove-red.mjs buckets, the same shape its JUnit reader and
// playwright-report.mjs give: `{ classname, name, failed, failure?, skipped }`
// (`failure` the reason, absent when blank).
//
// The report's shape is Jest's formatTestResults: `testResults` holds one entry per test
// file, `name` its absolute path, `status` and `message`, and `assertionResults` its
// tests, each with `ancestorTitles`, `title`, `status` and `failureMessages`. Each file's
// path is rewritten from the run folder, as vitest writes its own; a test's name is its
// describe titles and its own joined by ` > `, as vitest writes a nested name.
//
// A test passed, failed, or was skipped (`pending`, `skipped`, `todo` or `disabled`); any
// other status throws, so the report reads broken rather than as a pass. A file that
// failed with no tests (Jest could not run it: a missing module, a syntax error) is a
// failed load record named after its file, its reason the first line of its message
// below Jest's `Test suite failed to run` heading, its whole message kept as `detail`
// (js-import-red.mjs judges it). A run error (`runExecError`) or a report naming no test
// file is `broken`, never a red or a pass.
//
// Importable: isJestReport, parseJestReport.

import { relative, resolve } from "node:path";
import { firstLine, plainText } from "./playwright-report.mjs";

/** The parsed report, or undefined when `text` is not JSON with a `testResults` list. */
const reportOf = (text) => {
	try {
		const report = JSON.parse(text);
		return Array.isArray(report?.testResults) ? report : undefined;
	} catch {
		return undefined;
	}
};

/** True when a report's text is Jest's `--json` report. */
export const isJestReport = (text) => reportOf(text) !== undefined;

const SKIPPED = new Set(["pending", "skipped", "todo", "disabled"]);
const KNOWN = new Set(["passed", "failed", ...SKIPPED]);

// The heading Jest puts above a test file's own error.
const SUITE_FAILED = /^●?\s*Test suite failed to run$/;

/** The record of one test of the file at `classname`. */
const testRecord = (classname, test) => {
	const { status } = test;
	if (!KNOWN.has(status))
		throw new Error(`not a Jest JSON report (test status ${String(status)})`);
	const titles = [...(test.ancestorTitles ?? []), test.title];
	const failure =
		status === "failed"
			? firstLine(test.failureMessages?.[0]) || undefined
			: undefined;
	return {
		classname,
		name: titles.join(" > "),
		failed: status === "failed",
		...(failure === undefined ? {} : { failure }),
		skipped: SKIPPED.has(status),
	};
};

/** The reason a file failed to run: the first line of its message below Jest's
    heading, undefined when there is none. */
const loadReason = (message) =>
	plainText(message)
		.split(/\r?\n/)
		.map((line) => line.trim())
		.find((line) => line && !SUITE_FAILED.test(line));

/** The load record of a file that failed to run, marked `load` (js-import-red.mjs's
    jsLoadRecords takes it as one). */
const loadRecord = (classname, message) => {
	const failure = loadReason(message);
	return {
		classname,
		name: classname,
		load: true,
		failed: true,
		...(failure === undefined ? {} : { failure }),
		detail: plainText(message),
		skipped: false,
	};
};

/** The records of one test file of the report, its path read from `runDir`. */
const fileRecords = (file, runDir) => {
	if (typeof file?.name !== "string" || file.name === "")
		throw new Error("not a Jest JSON report (a test file with no name)");
	const classname = relative(runDir, resolve(runDir, file.name)).replace(
		/\\/g,
		"/",
	);
	const tests = file.assertionResults ?? [];
	if (tests.length === 0 && file.status === "failed")
		return [loadRecord(classname, file.message)];
	return tests.map((test) => testRecord(classname, test));
};

/** Why the run is broken: a run error, or no test file named at all. */
const brokenOf = (report) => {
	if (report.runExecError)
		return `jest run error: ${firstLine(report.runExecError.message) || "(no message)"}`;
	return report.testResults.length === 0 ? "jest ran no test file" : undefined;
};

/** The Jest `--json` report `text` of a run in `runDir`: `{ records, broken? }`.
    Throws when it is not a Jest JSON report. */
export const parseJestReport = (text, runDir) => {
	const report = reportOf(text);
	if (report === undefined)
		throw new Error("not a Jest JSON report (no testResults)");
	const records = report.testResults.flatMap((file) =>
		fileRecords(file, runDir),
	);
	const broken = brokenOf(report);
	return broken === undefined ? { records } : { records, broken };
};
