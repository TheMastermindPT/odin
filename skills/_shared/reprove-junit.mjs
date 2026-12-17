// reprove-junit.mjs — reads a reprove-red run's report mechanically: the `<testcase>`
// records of a JUnit report (parseJunit), a pytest load failure's one-line reason
// (pytestFaultReason) and a named test's bucket among a report's records (bucketOf),
// found by its path's dialect (pytest's dotted classnames, or the file path vitest, jest
// and Playwright write). No judgment of failure reasons: that is import-red.mjs's and
// js-import-red.mjs's.
//
// Importable: parseJunit, pytestFaultReason, bucketOf.

import { firstLine } from "./playwright-report.mjs";
import { extOf } from "./source-vocab.mjs";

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
    blank. `fault` keeps the element's message attribute and decoded body. */
export const parseJunit = (text) => {
	if (!/<testsuites?\b/.test(text))
		throw new Error("no <testsuites> or <testsuite> element");
	if (!/<\/testsuites?>\s*$/.test(text)) throw new Error("unterminated report");
	return [...text.matchAll(CASE_RE)].map(([, attrText, body = ""]) => {
		const { classname = "", name = "" } = attributes(attrText);
		const fault = body.match(FAULT_RE);
		return {
			classname: classname.replace(/\\/g, "/"),
			name,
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

// A test runner's title placeholders (vitest/jest `it.each`): printf-style and
// `$name` / `$a.b` interpolation; `%%` is a literal percent (S19, D39).
const PLACEHOLDER = /%%|%[sdifjoOp#]|\$[A-Za-z_][\w.]*/g;
const REGEXP_SPECIAL = /[.*+?^${}()|[\]\\]/g;
const escapeRegExp = (text) => text.replace(REGEXP_SPECIAL, (ch) => `\\${ch}`);

// One placeholder's value: one or more characters, never across a ` > ` nesting
// (S19 revision 1).
const PLACEHOLDER_VALUE = "(?:(?! > ).)+";

/** Whether a report case's name, in the file `path`, is the test `wanted` names: the
    whole name or the part after a ` > `; each placeholder in `wanted` stands for one
    or more characters, and never matches the file-level load record (name = path),
    so a load failure stays `failed-to-load` (S19 revision 1). */
const nameMatcher = (wanted, path) => {
	const found = [...wanted.matchAll(PLACEHOLDER)];
	if (found.length === 0) {
		return (name) => name === wanted || name.endsWith(` > ${wanted}`);
	}
	let pattern = "";
	let last = 0;
	for (const match of found) {
		pattern += escapeRegExp(wanted.slice(last, match.index));
		pattern += match[0] === "%%" ? "%" : PLACEHOLDER_VALUE;
		last = match.index + match[0].length;
	}
	pattern += escapeRegExp(wanted.slice(last));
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

/** The bucket of one named test, found by its path from the run folder, else by its path
    from the top folder (`topPath`, when they differ): a runner may write report paths
    from either (vitest from its root, pytest from its rootdir). */
export const bucketOf = (records, test) => {
	const found = bucketAt(records, test);
	if (found.bucket !== "not-found" || test.topPath === undefined) return found;
	return bucketAt(records, { ...test, path: test.topPath });
};

/** The bucket of one named test at its `path`: its matching records agree, disagree
    (`mixed`), or none exists — then the file's load failure, if any, is
    `failed-to-load`. */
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
	if (outcomes.size > 1) return { bucket: "mixed" };
	const [bucket] = outcomes;
	return bucket === "failed"
		? withReason(bucket, matches[0].failure)
		: { bucket };
};

/** A bucket with its reason, the reason left out when there is none (never blank). */
const withReason = (bucket, reason) =>
	reason === undefined ? { bucket } : { bucket, reason };
