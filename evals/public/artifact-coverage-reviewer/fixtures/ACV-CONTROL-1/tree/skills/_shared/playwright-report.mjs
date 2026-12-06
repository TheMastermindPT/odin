// playwright-report.mjs — reads a Playwright JSON report (`--reporter=json`) into the
// per-test records reprove-red.mjs buckets, the same shape its JUnit reader gives:
// `{ classname, name, failure?, skipped }`. Playwright's JUnit report is not used, since
// a spec that fails to load stops the run and leaves no trace in it; the JSON report
// names that spec in its `errors`.
//
// The report's paths are from the config's testDir (`config.rootDir`), so each is
// rewritten from the run folder, as vitest writes its own. A test is one record per
// project; its name is its describe titles and its own joined by ` > `, as vitest writes
// a nested name. A spec that failed to load is a failed record named after its file (the
// load record vitest writes). A run that stopped before any test (`stopped`) leaves every
// test it never reached unknown; one that stopped on an error naming no file (`No tests
// found`) is `broken`, never a red. So is one that stopped on load errors only in files
// no named test is in, such as the config or a shared helper (stoppedOutsideTargets):
// its real error is named instead of hiding behind every named test being unknown.
//
// Importable: isJsonReport, parsePlaywrightReport, stoppedOutsideTargets.

import { relative, resolve } from "node:path";

// An ANSI colour sequence, as Playwright writes into error messages.
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** The first line of an error message, its colours removed. */
const firstLine = (message) =>
	String(message ?? "")
		.replace(ANSI, "")
		.trim()
		.split(/\r?\n/)[0]
		.trim();

/** True when a report's text is JSON (Playwright's) rather than JUnit XML. */
export const isJsonReport = (text) => /^\s*\{/.test(text);

/** A result's error: `error`, else the first of `errors` (a release or a soft
    assertion may fill only the list). */
const errorOf = (result) => result.error ?? result.errors?.[0];

/** The failure of one Playwright test of one project, or undefined when it did not fail:
    its first error's first line. */
const failureOf = (test) => {
	if (test.status !== "unexpected") return undefined;
	const error = (test.results ?? []).map(errorOf).find(Boolean);
	return error ? firstLine(error.message) : "unexpected outcome";
};

const isSkipped = (test) =>
	test.status === "skipped" ||
	(test.status === "expected" && test.expectedStatus === "skipped");

/** The records of a suite and the suites under it; `titles` are its describe titles. */
const suiteRecords = (suite, titles, path) => {
	const own = (suite.specs ?? []).flatMap((spec) =>
		(spec.tests ?? []).map((test) => ({
			classname: path,
			name: [...titles, spec.title].join(" > "),
			failure: failureOf(test),
			skipped: isSkipped(test),
		})),
	);
	const nested = (suite.suites ?? []).flatMap((child) =>
		suiteRecords(child, [...titles, child.title], path),
	);
	return [...own, ...nested];
};

/** The parsed report object, or a throw naming why it is not Playwright's. */
const reportObject = (text) => {
	const report = JSON.parse(text);
	if (!Array.isArray(report?.suites))
		throw new Error("not a Playwright JSON report (no suites)");
	if (typeof report.config?.rootDir !== "string")
		throw new Error("not a Playwright JSON report (no config.rootDir)");
	return report;
};

/** The report `text` of a run in `runDir`: `{ records, stopped, broken? }`. Throws when it
    is not a Playwright JSON report. */
export const parsePlaywrightReport = (text, runDir) => {
	const report = reportObject(text);
	const fromRun = (file) =>
		relative(runDir, resolve(report.config.rootDir, file)).replace(/\\/g, "/");
	const tests = report.suites.flatMap((suite) =>
		suiteRecords(suite, [], fromRun(suite.file ?? suite.title)),
	);
	const errors = report.errors ?? [];
	const loads = errors
		.filter((e) => e.location?.file)
		.map((e) => {
			const path = fromRun(e.location.file);
			return {
				classname: path,
				name: path,
				failure: firstLine(e.message),
				skipped: false,
			};
		});
	const unplaced = errors.filter((e) => !e.location?.file);
	const stopped = tests.length === 0 && errors.length > 0;
	return {
		records: [...tests, ...loads],
		stopped,
		loads,
		...(stopped && loads.length === 0 && unplaced.length > 0
			? { broken: `playwright ran no test: ${firstLine(unplaced[0].message)}` }
			: {}),
	};
};

/** Why a parsed report's run is broken although it named files: it stopped before any
    test on load errors in files none of which is a target (`targets`, a Set of paths
    from the run folder), such as the config or a shared helper, so no named test can
    be read and the run is not the slice's red. Undefined otherwise. */
export const stoppedOutsideTargets = (report, targets) => {
	const loads = report.stopped ? (report.loads ?? []) : [];
	if (loads.length === 0) return undefined;
	if (loads.some((load) => targets.has(load.classname))) return undefined;
	return `playwright stopped before any test: ${loads[0].classname}: ${loads[0].failure}`;
};
