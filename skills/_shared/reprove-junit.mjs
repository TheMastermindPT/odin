// reprove-junit.mjs — reads a reprove-red run's report mechanically: the `<testcase>`
// records of a JUnit report (parseJunit), a pytest load failure's one-line reason
// (pytestFaultReason), a named test's bucket among a report's records (bucketOf),
// found by its path's dialect (pytest's dotted classnames, or the file path vitest, jest
// and Playwright write), the records of a runner whose root is a subfolder placed from the
// run folder (fromRunRoot), and whether they show a whole test file passing (fileUnshown).
// No judgment of failure reasons: that is import-red.mjs's and js-import-red.mjs's.
//
// It also tells a run whose report holds no test of a file it was given (uncollectedIn,
// isEmptyRun), and one whose app never started (unprovable).
//
// Importable: parseJunit, fromRunRoot, pytestFaultReason, bucketOf, recordsOf,
// tablePlaceOf, fileUnshown, reportPaths, uncollectedIn, isEmptyRun, unprovable.

import { relative, resolve } from "node:path";
import { BUILD_FIRST } from "./electron-launch.mjs";
import { firstLine } from "./playwright-report.mjs";
import { extOf } from "./source-vocab.mjs";
import { titlePattern } from "./title-pattern.mjs";

const ENTITIES = { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

/** Text with XML character and entity references decoded. */
const decode = (text) =>
	text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, ref) => {
		if (ref[0] !== "#") return ENTITIES[ref] ?? whole;
		const hex = ref[1].toLowerCase() === "x";
		return String.fromCodePoint(
			Number.parseInt(ref.slice(hex ? 2 : 1), hex ? 16 : 10),
		);
	});

/** The attributes of one start tag's text, decoded. */
const attributes = (text) =>
	Object.fromEntries(
		[...text.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [
			m[1],
			decode(m[2] ?? m[3]),
		]),
	);

const CASE_RE = /<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g;
const FAULT_RE = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/;

/** The reason of a `<failure>`/`<error>`, its colours removed: its message's first line,
    else (a blank message) its decoded text's; undefined when both are blank (S1-8). */
const faultMessage = ([, , attrText, inner = ""]) =>
	firstLine(attributes(attrText).message) ||
	firstLine(decode(inner)) ||
	undefined;

/** The `<testcase>` records of a JUnit report; a text with no suite element is broken.
    `failed` is whether a `<failure>`/`<error>` is there, never whether it has text (an
    empty `<failure message=""/>` is a failed test); `failure` is its reason, absent when
    blank. `fault` keeps the element's message attribute and decoded body; `file` the test's
    file when the runner writes one (`node --test`, pytest's xunit1). */
export const parseJunit = (text) => {
	if (!/<testsuites?\b/.test(text))
		throw new Error("no <testsuites> or <testsuite> element");
	if (!/<\/testsuites?>\s*$/.test(text)) throw new Error("unterminated report");
	return [...text.matchAll(CASE_RE)].map(([, attrText, body = ""]) => {
		const { classname = "", name = "", file } = attributes(attrText);
		const fault = body.match(FAULT_RE);
		return {
			classname: classname.replace(/\\/g, "/"),
			name,
			...(file === undefined ? {} : { file: file.replace(/\\/g, "/") }),
			failed: fault !== null,
			failure: fault ? faultMessage(fault) : undefined,
			fault: fault && {
				message: attributes(fault[2]).message ?? "",
				body: decode(fault[3] ?? ""),
			},
			skipped: /<skipped\b/.test(body),
		};
	});
};

/** A JUnit report's `records` with the file each names read from the run folder: Vitest
    writes it from its root, which a config may put in a subfolder (`root: "app"`, so
    `app/tests/a.test.ts` reads `tests/a.test.ts`). Such a name is taken for the one file
    of `selected` (the files the run was given) that ends in it, unless it is a file of
    the run folder itself (`isFile`). */
export const fromRunRoot = (records, selected, isFile) => {
	const places = new Map();
	const placeOf = (name) => {
		const ending = selected.filter((path) => path.endsWith(`/${name}`));
		const isOwn = ending.length !== 1 || selected.includes(name);
		return isOwn || isFile(name) ? name : ending[0];
	};
	return records.map((record) => {
		const { classname, name } = record;
		if (!places.has(classname)) places.set(classname, placeOf(classname));
		const place = places.get(classname);
		if (place === classname) return record;
		return {
			...record,
			classname: place,
			name: name === classname ? place : name,
		};
	});
};

// A pytest traceback marker line: `E` then whitespace or nothing, never `E:\…` (D9).
const PYTEST_MARKER = /^E(\s|$)/;

/** A pytest load failure's reason (D9): the last marker line with text after the
    marker, else the body's first non-blank line, else the fault's message's first
    line, so a reason is always one stdout line. */
export const pytestFaultReason = ({ message, body }) => {
	const bodyLines = body.split("\n").map((line) => line.replace(/\r$/, ""));
	const marked = bodyLines
		.filter((line) => PYTEST_MARKER.test(line))
		.map((line) => line.slice(1).replace(/^\s+/, ""))
		.filter((text) => text.trim() !== "");
	if (marked.length > 0) return marked.at(-1);
	const first = bodyLines.find((line) => line.trim() !== "");
	return (first ?? message).trim().split(/\r?\n/)[0].trim();
};

const outcomeOf = (record) =>
	record.failed ? "failed" : record.skipped ? "skipped" : "passed";

// One character of a filled-in value: any, but never across a ` > ` nesting (S19
// revision 1).
const VALUE_CHAR = "(?:(?! > ).)";

/** Whether a report case's name, in the file `path`, is the test `wanted` names: the
    whole name or the part after a ` > `; each part of `wanted` a run fills in
    (title-pattern.mjs) stands for its value, and never matches the file-level load record
    (name = path), so a load failure stays `failed-to-load` (S19 revision 1). */
const nameMatcher = (wanted, path) => {
	const pattern = titlePattern(wanted, { char: VALUE_CHAR });
	const title = new RegExp(`^(?:.* > )?${pattern}$`, "s");
	return (name) => name !== path && title.test(name);
};

/** A vitest/jest record of the test: its classname is the file path. */
const pathRecordMatcher = ({ path, name }) => {
	const isNamed = nameMatcher(name, path);
	return (r) => r.classname === path && isNamed(r.name);
};

/** A `.py` test path's dotted form: `src/pkg/test_mod.py` → `src.pkg.test_mod`. */
const dottedOf = (path) => path.slice(0, -".py".length).replaceAll("/", ".");

/** A pytest record of the test, matched forward from the `--test` path (D1): the
    classname is the path's dotted form, plus the classes when the name gives them; the
    function's name may carry a `[…]` case id unless the wanted name has its own. */
const pytestRecordMatcher = ({ path, name }) => {
	const dotted = dottedOf(path);
	// Split on `::` only before the first `[`: a case id may hold `::` itself.
	const bracket = name.indexOf("[");
	const head = bracket < 0 ? name : name.slice(0, bracket);
	const parts = head.split("::");
	const fn = parts.at(-1) + name.slice(head.length);
	const classes = parts.slice(0, -1);
	const inClass =
		classes.length === 0
			? (c) => c === dotted || c.startsWith(`${dotted}.`)
			: (c) => c === [dotted, ...classes].join(".");
	const isNamed = fn.includes("[")
		? (n) => n === fn
		: (n) => n === fn || (n.startsWith(`${fn}[`) && n.endsWith("]"));
	return (r) => inClass(r.classname) && isNamed(r.name);
};

/** A vitest file's load failure, `{ reason? }`: a failed record named after the file,
    whose classname is the file too; undefined when the file loaded. */
const pathLoad = (records, { path }) => {
	const load = records.find(
		(r) => r.failed && r.classname === path && r.name === path,
	);
	return load && { reason: load.failure };
};

/** A pytest file's load failure, `{ reason? }`: a record with an empty classname, named
    after the file's dotted form, holding a fault (D9); undefined when the file loaded. */
const pytestLoad = (records, { path }) => {
	const dotted = dottedOf(path);
	const load = records.find(
		(r) => r.fault && r.classname === "" && r.name === dotted,
	);
	return load && { reason: pytestFaultReason(load.fault) || undefined };
};

// How a named test is found in the report, chosen by its path's extension (D2).
const PYTEST_DIALECT = { matcher: pytestRecordMatcher, loadOf: pytestLoad };
const PATH_DIALECT = { matcher: pathRecordMatcher, loadOf: pathLoad };
const dialectOf = (test) =>
	extOf(test.path) === "py" ? PYTEST_DIALECT : PATH_DIALECT;

/** The records of one named test, found as bucketOf finds them; none when it did not run. */
export const recordsOf = (records, test) => {
	const { matcher } = dialectOf(test);
	const found = records.filter(matcher(test));
	return found.length > 0 || test.topPath === undefined
		? found
		: records.filter(matcher({ ...test, path: test.topPath }));
};

/** The classes of a pytest record of `test`, from the dotted path its classname starts
    with. */
const classesOf = ({ classname }, { path, topPath = path }) => {
	const file = [path, topPath]
		.map(dottedOf)
		.find((dotted) => `${classname}.`.startsWith(`${dotted}.`));
	return classname
		.slice(file?.length ?? 0)
		.split(".")
		.filter(Boolean);
};

/** Where a record of `test` (recordsOf) stands: `names`, what `--test` takes after the
    file to name it alone; `title`, its own name; and `place`, the same for each row of one
    table: a pytest function's file and classes, null for one that has no case id, or the
    describes of a JS/TS title. */
export const tablePlaceOf = (record, test) => {
	const { classname, name } = record;
	if (dialectOf(test) === PYTEST_DIALECT)
		return {
			names: [...classesOf(record, test), name].join("::"),
			title: name,
			place: name.includes("[") ? classname : null,
		};
	const pattern = titlePattern(test.name, { char: VALUE_CHAR });
	const [, place = ""] = new RegExp(`^(.* > )?${pattern}$`, "s").exec(name);
	return { names: name, title: name.slice(place.length), place };
};

/** The bucket of one named test, found by its path from the run folder, else by its path
    from the top folder (`topPath`, when they differ): a runner may write report paths
    from either (vitest from its root, pytest from its rootdir). */
export const bucketOf = (records, test) => {
	const found = bucketAt(records, test);
	if (found.bucket !== "not-found" || test.topPath === undefined) return found;
	return bucketAt(records, { ...test, path: test.topPath });
};

/** The bucket of one named test at its `path`: its matching records agree, disagree
    (`mixed`, `failure` the reason of one that failed, "" for a blank one), or none exists — then the file's load
    failure, if any, is `failed-to-load`. */
const bucketAt = (records, test) => {
	const dialect = dialectOf(test);
	const matches = records.filter(dialect.matcher(test));
	if (matches.length === 0) {
		const load = dialect.loadOf(records, test);
		return load === undefined
			? { bucket: "not-found" }
			: withReason("failed-to-load", load.reason);
	}
	const outcomes = new Set(matches.map(outcomeOf));
	if (outcomes.size > 1) {
		const failed = matches.find((r) => r.failed);
		return {
			bucket: "mixed",
			...(failed && { failure: failed.failure ?? "" }),
		};
	}
	const [bucket] = outcomes;
	return bucket === "failed"
		? withReason(bucket, matches[0].failure)
		: { bucket };
};

/** True when the record `r` is of the test file at one of `paths`: its classname names the
    file (dotted for pytest, whose load record has the name alone), or its `file` does. */
const isOfFile = (r, paths) =>
	paths.some((path) => {
		if (r.classname === path || r.file?.toLowerCase() === path.toLowerCase())
			return true;
		if (extOf(path) !== "py") return false;
		const dotted = dottedOf(path);
		return `${r.classname || r.name}.`.startsWith(`${dotted}.`);
	});

/** The ways a report may write the test file at `path` of the run folder `runDir` of the
    scratch copy: from that folder, from the top folder, absolute. */
export const reportPaths = ({ runDir, scratch }, path) => {
	const at = resolve(runDir, path);
	const top = relative(scratch, at).replace(/\\/g, "/");
	return [path, top, at.replace(/\\/g, "/")];
};

/** The test files the run was given that its report holds no test of, each with what to do
    (odin#134; `run.ways` once Vitest was asked, reprove-vitest.mjs): a Map(path -> why).
    None in a Python run, whose exit code tells it, nor for a report that says why the
    runner stopped. */
export const uncollectedIn = (run, { records, broken, stopped }) => {
	const isSilent = [run.python, broken, stopped, !records].some(Boolean);
	const isGone = (path) =>
		!records.some((record) => isOfFile(record, reportPaths(run, path)));
	return new Map(
		(isSilent ? [] : run.selected.filter(isGone)).map((path) => [
			path,
			`the runner collected no test in ${path}; ${run.ways?.get(path) ?? "if another config holds it, pass --config <file>"}`,
		]),
	);
};

/** True for a run that names no test, not Python's, whose report holds none: a runner that
    found no test exits 1 (Vitest), yet nothing ran, so nothing is red. */
export const isEmptyRun = ({ python, named }, { records }) =>
	!python && named.length === 0 && records?.length === 0;

/** Why a run proves nothing here, or undefined: one of its named tests, or any test of a
    run that names none, failed because its app never started (playwright-report.mjs
    `unlaunched`), so it says nothing of the code: a set-up failure, never a red. */
export const unprovable = ({ records = [] }, named) => {
	const own =
		named.length > 0
			? named.flatMap((test) => recordsOf(records, test))
			: records;
	const test = own.find(({ unlaunched }) => unlaunched);
	return (
		test &&
		`cannot be proved here: the app of ${test.classname} :: ${test.name} did not start (${test.failure ?? "no message"}), so none of its code was tested; ${BUILD_FIRST}`
	);
};

/** Why the records do not show that every test of a file passes, or undefined: `paths` are
    the ways a report may write the file (from the run folder, from the top folder,
    absolute). It has to hold a passed test and none that failed or was skipped. */
export const fileUnshown = (records, paths) => {
	const own = records.filter((r) => isOfFile(r, paths));
	const bad = own.find((r) => r.failed) ?? own.find((r) => r.skipped);
	if (bad !== undefined) return `${outcomeOf(bad)}: ${bad.name}`;
	return own.length === 0 ? "no result" : undefined;
};

/** A bucket with its reason, the reason left out when there is none (never blank). */
const withReason = (bucket, reason) =>
	reason === undefined ? { bucket } : { bucket, reason };
