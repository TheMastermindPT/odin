// playwright-report.mjs — reads a Playwright JSON report (`--reporter=json`) into the
// per-test records reprove-red.mjs buckets, the same shape its JUnit reader gives:
// `{ classname, name, failed, failure?, skipped }` (`failure` the reason, absent when blank;
// `unlaunched` on a test whose app or browser never started, odin#131). Playwright's JUnit report is not used, since
// a spec that fails to load stops the run and leaves no trace in it; the JSON report
// names that spec in its `errors`.
//
// The report's paths are from the config's testDir (`config.rootDir`), so each is
// rewritten from the run folder, as vitest writes its own. A test is one record per
// project; its name is its describe titles and its own joined by ` > `, as vitest writes
// a nested name. A spec that failed to load is a failed record named after its file (the
// load record vitest writes), its whole message kept as `detail` (js-import-red.mjs reads
// a require stack's importing file there). A run that stopped before any test (`stopped`) leaves every
// test it never reached unknown; one that stopped on an error naming no file (`No tests
// found`) is `broken`, never a red. So is one that stopped on load errors only in files
// no named test is in, such as the config or a shared helper (stoppedOutsideTargets):
// its real error is named instead of hiding behind every named test being unknown.
//
// In an ESM project ("type": "module") a missing module's load error names no file of its
// own (`location.file` is `<anonymous>` or missing); its message reads `Error: Cannot find
// module '<path>' imported from <importer>`. That error stands in its importer, but only
// one inside the scratch copy and not under node_modules/ (W3a S1b): a spec's import is
// the spec's load, a shared helper's is the helper's (still outside the targets), and
// any other keeps its own place, so the run still reads broken. A native-ESM missing
// export (`The requested module '<specifier>' does not provide an export named '<name>'`,
// no location at all in Playwright 1.65.1) stands in the one named test file that imports
// `<name>` from `<specifier>`; with none or several it stays unplaced.
//
// An error that stands in no file beside load errors that do is broken too (a
// globalSetup error), except Playwright's own trailing `Error: No tests found` summary.
//
// Importable: firstLine, plainText, isJsonReport, parsePlaywrightReport,
// stoppedOutsideTargets.

import { readFileSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";

// An ANSI colour sequence, as Playwright writes into error messages (a JUnit report
// from a coloured runner carries them too).
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** An error message as text, its colours removed. */
export const plainText = (message) => String(message ?? "").replace(ANSI, "");

/** The first line of an error message, its colours removed; empty when it is blank. */
export const firstLine = (message) =>
	plainText(message).trim().split(/\r?\n/)[0].trim();

/** True when a report's text is JSON (Playwright's) rather than JUnit XML. */
export const isJsonReport = (text) => /^\s*\{/.test(text);

/** A result's error: `error`, else the first of `errors` (a release or a soft
    assertion may fill only the list). */
const errorOf = (result) => result.error ?? result.errors?.[0];

/** The reason one Playwright test of one project failed: its first error's first line,
    undefined when that is blank or the test did not fail (`failed` says which). */
const failureOf = (test) => {
	if (test.status !== "unexpected") return undefined;
	const error = (test.results ?? []).map(errorOf).find(Boolean);
	return error ? firstLine(error.message) || undefined : "unexpected outcome";
};

const TIMED_OUT = /^(?:Test timeout of|"\w+" hook timeout)/;
/** A failed launch, or the line of a code frame that was launching when the time ran out. */
const LAUNCH =
	/\b(?:electron|browserType)\.launch\w*: |^\s*>\s*\d+ \|.*\.launch\w*\s*\(/m;

/** True when an attempt ended because its app or browser did not start: that is its first
    error, or its time ran out while it was starting. */
const isUnlaunched = (result) => {
	const errors = [result.error, ...(result.errors ?? [])].filter(Boolean);
	const texts = errors.map(({ message }) => plainText(message));
	return TIMED_OUT.test(firstLine(texts[0]))
		? texts.some((text) => LAUNCH.test(text))
		: LAUNCH.test(firstLine(texts[0]));
};

/** True for a failed test that no attempt got past the launch of its app (odin#131). */
const neverLaunched = (test) => {
	const attempts = (test.results ?? []).filter(errorOf);
	return (
		test.status === "unexpected" &&
		attempts.length > 0 &&
		attempts.every(isUnlaunched)
	);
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
			failed: test.status === "unexpected",
			failure: failureOf(test),
			skipped: isSkipped(test),
			...(neverLaunched(test) ? { unlaunched: true } : {}),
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

// The importing file Node's ESM missing-module message names.
const IMPORTED_FROM = / imported from (.+)$/;

// A path from the scratch copy that is not inside it: the copy itself, or one up from it.
const NOT_INSIDE = /^(?:$|\.\.(?:\/|$))/;

/** True when `path` is inside the scratch copy and not under a node_modules/ folder. */
const isLocal = (path, scratch) => {
	const rel = relative(scratch, resolve(path)).replace(/\\/g, "/");
	if (NOT_INSIDE.test(rel) || isAbsolute(rel)) return false;
	return !/(^|\/)node_modules\//.test(rel);
};

// Node's native-ESM missing export: the specifier as the importing file wrote it, then
// the name (Playwright 1.65.1 gives such an error no location at all).
const MISSING_EXPORT =
	/The requested module '([^']+)' does not provide an export named '([^']+)'/;

// An `import { … } from "<specifier>"` (or `export { … } from`) statement.
const IMPORT_FROM =
	/\b(?:import|export)\s+([^;]*?)\s+from\s+(['"])([^'"\n]+)\2/g;

/** True when `source` imports the named export `name` from `specifier`. */
const importsName = (source, name, specifier) =>
	[...source.matchAll(IMPORT_FROM)].some(
		(m) =>
			m[3] === specifier &&
			(/\{([^}]*)\}/.exec(m[1])?.[1] ?? "")
				.split(",")
				.map(
					(part) =>
						part
							.trim()
							.replace(/^type\s+/, "")
							.split(/\s+as\s+/)[0],
				)
				.includes(name),
	);

/** The text of the file at `path` on disk, "" when it cannot be read. */
const fileText = (path) => {
	try {
		return readFileSync(path, "utf-8");
	} catch {
		return "";
	}
};

/** The one target spec (absolute, from `runDir`) whose source (`sourceOf`) imports the
    missing named export the error states from the module it names; undefined with none
    or several, so the error stays unplaced. */
const exportImporter = (error, { runDir, targets, sourceOf }) => {
	const missing = MISSING_EXPORT.exec(firstLine(error.message));
	if (!missing) return undefined;
	const [, specifier, name] = missing;
	const hits = targets.filter((target) =>
		importsName(sourceOf(target) ?? "", name, specifier),
	);
	return hits.length === 1 ? resolve(runDir, hits[0]) : undefined;
};

/** The file a load error stands in: its `location.file`, else — when Playwright names
    none or `<anonymous>`, as for an ESM project's missing module — the importer its
    message names (`imported from <path>`), when that is local (isLocal), or for a
    native-ESM missing export the one target spec importing that name (exportImporter).
    Undefined when it names none. */
const loadFileOf = (error, place) => {
	const file = error.location?.file;
	if (file && file !== "<anonymous>") return file;
	const from = IMPORTED_FROM.exec(firstLine(error.message))?.[1];
	if (from) return isLocal(from, place.scratch) ? from : file;
	return exportImporter(error, place) ?? file;
};

// Playwright's own summary after a run that ran nothing; never an error of its own.
const NO_TESTS_FOUND = /^Error: No tests found\b/;

/** Why the run is broken by its errors that stand in no file (`unplaced`): with no load
    error, any of them when the run stopped; beside load errors, any but Playwright's
    trailing `No tests found` summary (a globalSetup error). Undefined otherwise. */
const unplacedBroken = ({ stopped, loads, unplaced }) => {
	if (loads.length === 0)
		return stopped && unplaced.length > 0
			? `playwright ran no test: ${firstLine(unplaced[0].message)}`
			: undefined;
	const other = unplaced.find(
		(error) => !NO_TESTS_FOUND.test(firstLine(error.message)),
	);
	return other
		? `playwright reported an error no file holds: ${firstLine(other.message)}`
		: undefined;
};

/** The load record of an error that stands in the file `path` (from the run folder),
    marked `load` (js-import-red.mjs's jsLoadRecords takes it as one). */
const loadRecord = (error, path) => ({
	classname: path,
	name: path,
	load: true,
	failed: true,
	failure: firstLine(error.message) || undefined,
	// The whole message, colours removed: a CommonJS missing module names its importing
	// file only in the require stack below its first line.
	detail: plainText(error.message),
	skipped: false,
});

/** The report `text` of a run in `runDir`, inside the scratch copy `scratch` (the run
    folder when not given), whose named test files are `targets` (paths from the run
    folder) read by `sourceOf` (from disk under the run folder by default):
    `{ records, stopped, loads, broken? }`. Throws when it is not a Playwright JSON
    report. */
export const parsePlaywrightReport = (
	text,
	runDir,
	scratch = runDir,
	{
		targets = [],
		sourceOf = (target) => fileText(resolve(runDir, target)),
	} = {},
) => {
	const report = reportObject(text);
	const fromRun = (file) =>
		relative(runDir, resolve(report.config.rootDir, file)).replace(/\\/g, "/");
	const tests = report.suites.flatMap((suite) =>
		suiteRecords(suite, [], fromRun(suite.file ?? suite.title)),
	);
	const place = { scratch, runDir, targets, sourceOf };
	const errors = (report.errors ?? []).map((error) => ({
		error,
		file: loadFileOf(error, place),
	}));
	const loads = errors
		.filter(({ file }) => file)
		.map(({ error, file }) => loadRecord(error, fromRun(file)));
	const unplaced = errors.filter(({ file }) => !file).map(({ error }) => error);
	const stopped = tests.length === 0 && errors.length > 0;
	const broken = unplacedBroken({ stopped, loads, unplaced });
	return {
		records: [...tests, ...loads],
		stopped,
		loads,
		...(broken ? { broken } : {}),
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
	return `playwright stopped before any test: ${loads[0].classname}: ${loads[0].failure ?? "(no message)"}`;
};
