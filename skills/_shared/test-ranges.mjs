// test-ranges.mjs — where one named test sits in a test file, and whether it still runs:
// the lines it spans, its text, and whether it is skipped. earlier-proofs.mjs reads it on
// both sides of a slice's diff to tell an edited earlier test from one that only moved.
//
// Python: the test is its `def` with the `@…` decorators above it (blank and comment
// lines between them stepped over), through the line before the next non-blank,
// non-comment line indented no deeper than the `def` after its (maybe multi-line)
// header. It is skipped under `@pytest.mark.skip`, `skipif` or `xfail` on the `def` or
// any enclosing class, or in a module-level or class-level `pytestmark = …`.
//
// JS/TS: the test is the test-registration call (`it`/`test`/`xit`/`xtest`/`fit`/`ftest`/
// `specify` with only test modifiers after it; never `describe`, a hook or `expect`) whose
// first argument is the title as a whole string, from
// its callee (`it`, `test.only`, or the `it.each(…)` table before it, each maybe with type
// arguments, type-arguments.mjs) to its closing parenthesis, found by a scan that knows
// strings, comments, template literals, regular expressions and, outside `.ts` files, JSX
// (jsx-scan.mjs). It is skipped when its callee or an enclosing call's is `.skip`,
// `.todo`, `.fixme`, `.skipIf(…)` or `.runIf(…)`, or `xit` / `xtest` / `xdescribe`. A
// title found only inside a comment is `commented`; one that only titles a describe
// (`describe`, `xdescribe`, `fdescribe`, `suite`, `context`, `test.describe`, with their
// modifiers) is `describe: true`, never a test (odin#68). A file the scan cannot balance, or
// where a test's name may be a compared value, is `{ ok: false }`, never a test that is
// absent.
//
// `skipped` is false, `"conditional"` (`skipIf`, `runIf`, `mark.skipif`) or
// `"unconditional"` (every other skip, `mark.xfail` included).
//
// Which names register or group tests, and how a name skips, is js-test-names.mjs's.
//
// Importable (pure): locateTest, testFrame, scanTests.

import {
	DESCRIBE_HEADS,
	groupsTests as isGroupName,
	registersTest as isTestName,
	skipOfName,
	strongest,
	TEST_HEADS,
} from "./js-test-names.mjs";
import {
	openElement,
	opensElement,
	readsJsx,
	tagStep,
	textStep,
	typeArgumentStep,
} from "./jsx-scan.mjs";
import {
	IN_BLOCK,
	IN_TABLE,
	isLiteralJsTable,
	isLiteralPythonMarks,
} from "./test-tables.mjs";
import {
	enclosingClasses,
	enclosingClassLines,
	escapedFor,
	indentOf,
	isPython,
	isWrittenTitle,
	PY_DEF,
} from "./test-titles.mjs";
import {
	noteTypeMark,
	noteValue,
	typeArgumentsBefore,
} from "./type-arguments.mjs";
import { expectsValue, VALUE } from "./value-position.mjs";

// ---- Python ----

const PY_SKIP = /^[ \t]*@(?:pytest\.)?mark\.(skip|skipif|xfail)\b/;
const PY_MARK = /\bmark\.(skip|skipif|xfail)\b/g;
const PYTESTMARK = /^[ \t]*pytestmark[ \t]*=/;

const markKind = (mark) =>
	mark === "skipif" ? "conditional" : "unconditional";

const isCode = (line) => line.trim() !== "" && !line.trim().startsWith("#");

const bracketDepth = (line) =>
	(line.match(/[([{]/g) ?? []).length - (line.match(/[)\]}]/g) ?? []).length;

/** The text of the statement that starts at line `at`, through the line that balances
    its brackets (a multi-line `pytestmark = [ … ]`). */
const statementAt = (lines, at) => {
	let depth = 0;
	for (let i = at; i < lines.length; i++) {
		depth += bracketDepth(lines[i]);
		if (depth <= 0) return lines.slice(at, i + 1).join("\n");
	}
	return lines.slice(at).join("\n");
};

/** The `pytestmark = …` statements at `indent` in lines `from..to`. */
const pytestmarksIn = (lines, [from, to], indent) =>
	lines.slice(from, to + 1).flatMap((line, k) => {
		const isMark = PYTESTMARK.test(line) && indentOf(line) === indent;
		return isMark ? [statementAt(lines, from + k)] : [];
	});

/** The skip kinds of those statements. */
const pytestmarkKinds = (lines, range, indent) =>
	pytestmarksIn(lines, range, indent)
		.flatMap((text) => [...text.matchAll(PY_MARK)])
		.map((m) => markKind(m[1]));

/** The first line of the decorators above the `def` at `at`, or `at`: blank and comment
    lines between them are stepped over, the first other code line ends the scan. */
const decoratorStart = (lines, at) => {
	const indent = indentOf(lines[at]);
	let start = at;
	for (let i = at - 1; i >= 0; i--) {
		const line = lines[i];
		if (!isCode(line)) continue;
		const deeper = indentOf(line) > indent || line.trim().startsWith(")");
		if (indentOf(line) === indent && line.trim().startsWith("@")) start = i;
		else if (!deeper) break;
	}
	return start;
};

/** The last line of the `def` or `class` header at `at`: the line that balances its
    brackets (a multi-line `def test_x(\n a,\n):`). */
const headerEnd = (lines, at) => {
	let depth = bracketDepth(lines[at]);
	let end = at;
	while (depth > 0 && end + 1 < lines.length) {
		end++;
		depth += bracketDepth(lines[end]);
	}
	return end;
};

/** The last line of the body of the `def` or `class` at `at`. */
const bodyEnd = (lines, at) => {
	const indent = indentOf(lines[at]);
	for (let i = headerEnd(lines, at) + 1; i < lines.length; i++)
		if (isCode(lines[i]) && indentOf(lines[i]) <= indent) return i - 1;
	return lines.length - 1;
};

/** The `def` lines whose pytest node id (classes and name) is `nodeId`. */
const defLines = (lines, nodeId) => {
	const wanted = nodeId.split("[")[0];
	return lines.flatMap((line, i) => {
		const def = PY_DEF.exec(line);
		if (!def) return [];
		const chain = enclosingClasses(lines, i);
		return chain && [...chain, def[2]].join("::") === wanted ? [i] : [];
	});
};

/** The skip kinds of the `@…mark.skip/skipif/xfail` decorators directly above line `at`. */
const decoratorKinds = (lines, at) =>
	lines
		.slice(decoratorStart(lines, at), at)
		.map((line) => PY_SKIP.exec(line)?.[1])
		.filter(Boolean)
		.map(markKind);

/** The skip kinds the `class` at line `at` puts on its methods: its decorators and a
    `pytestmark = …` in its body. */
const classKinds = (lines, at) => {
	const end = bodyEnd(lines, at);
	const header = headerEnd(lines, at);
	const first = lines.findIndex(
		(line, i) => i > header && i <= end && isCode(line),
	);
	const body =
		first < 0
			? []
			: pytestmarkKinds(lines, [first, end], indentOf(lines[first]));
	return [...decoratorKinds(lines, at), ...body];
};

/** How the `def` at line `at` is skipped: by its own decorators, a module-level
    `pytestmark`, or any enclosing class; `"unconditional"`, `"conditional"` (skipif)
    or false. */
const pythonSkip = (lines, at) =>
	strongest([
		...decoratorKinds(lines, at),
		...pytestmarkKinds(lines, [0, lines.length - 1], 0),
		...(enclosingClassLines(lines, at) ?? []).flatMap((c) =>
			classKinds(lines, c),
		),
	]);

const trimEnd = (lines) => {
	const out = [...lines];
	while (out.length && !isCode(out.at(-1))) out.pop();
	return out;
};

const locatePython = (source, nodeId) => {
	const lines = source.split(/\r?\n/);
	const [at] = defLines(lines, nodeId);
	if (at === undefined) return { ok: true, found: false };
	const start = decoratorStart(lines, at);
	const end = bodyEnd(lines, at);
	return {
		ok: true,
		found: true,
		lines: [start + 1, end + 1],
		text: trimEnd(lines.slice(start, end + 1)).join("\n"),
		skipped: pythonSkip(lines, at),
	};
};

// ---- JS/TS: a scan that knows strings, comments, templates and regexes ----

const OPEN = { "(": ")", "[": "]", "{": "}" };
const CLOSE = new Set([")", "]", "}"]);

class Unbalanced extends Error {}

// One-line literals, matched from a given index (sticky): a quoted string, a regular
// expression (a `/` inside a `[…]` class does not end it), and the text of a template
// literal up to its closing backtick or a `${`.
const STRING = /(['"])(?:\\.|(?!\1)[^\\\n])*\1/y;
const REGEX = /\/(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\[\n])+\/[A-Za-z]*/y;
const TEMPLATE_TEXT = /(?:\\[\s\S]|[^\\`$]|\$(?!\{))*/y;

/** The index just past the `sticky` match at `i`; throws Unbalanced without one. */
const matchEnd = (sticky, source, i) => {
	sticky.lastIndex = i;
	if (sticky.exec(source) === null) throw new Unbalanced();
	return sticky.lastIndex;
};

/** The end of the comment at `i` (`//` or a block), recording it in `scan`. */
const commentEnd = (scan, source, i) => {
	const block = source[i + 1] === "*";
	const stop = block ? source.indexOf("*/", i + 2) : source.indexOf("\n", i);
	if (block && stop < 0) throw new Unbalanced();
	const end = stop < 0 ? source.length : stop + (block ? 2 : 0);
	scan.comments.push({ at: i, text: source.slice(i, end) });
	return end;
};

/** `source` with each of its `comments` turned to spaces, so every index stays put. What
    stands before a call is read back from this: a comment is never part of a name. */
const withoutComments = (source, comments) => {
	let code = "";
	let from = 0;
	for (const { at, text } of comments) {
		code += source.slice(from, at) + " ".repeat(text.length);
		from = at + text.length;
	}
	return code + source.slice(from);
};

/** Note the code character `ch` (or VALUE), ending at `end`, as the last one read. */
const sawCode = (scan, ch, end) => {
	scan.prev = ch;
	scan.prevEnd = end;
};

const record = (scan, start, end, source) => {
	scan.strings.push({
		start,
		end,
		quote: source[start],
		raw: source.slice(start + 1, end - 1),
		parents: scan.stack.filter((b) => b.ch === "(").map((b) => b.at),
		brackets: scan.stack.map(({ ch, at }) => ({ ch, at })),
	});
};

/** Close the template literal whose backtick is at `j`. */
const endTemplate = (scan, source, j) => {
	const start = scan.template.pop();
	if (start.plain) record(scan, start.at, j + 1, source);
	scan.templates.set(j + 1, start.at);
	sawCode(scan, "`", j + 1);
	return { end: j + 1, mode: "code" };
};

/** Read a template literal from `i` (just past its backtick) to its end or a `${`. */
const templatePart = (scan, source, i) => {
	const j = matchEnd(TEMPLATE_TEXT, source, i);
	if (j >= source.length) throw new Unbalanced();
	if (source[j] === "`") return endTemplate(scan, source, j);
	scan.template.at(-1).plain = false;
	scan.stack.push({ ch: "${", at: j });
	scan.prevEnd = j + 2;
	return { end: j + 2, mode: "code" };
};

/** Handle a closing bracket at `i`; returns the mode it goes back to: a template for the
    end of a `${`, the tag or text around a JSX container, else code. */
const closeBracket = (scan, source, i) => {
	const top = scan.stack.pop();
	if (top === undefined) throw new Unbalanced();
	if (top.ch === "${" && source[i] === "}") return "template";
	if (OPEN[top.ch] !== source[i]) throw new Unbalanced();
	if (top.ch === "{") scan.braces.set(top.at, i);
	if (top.ch === "(") {
		scan.parens.set(top.at, i);
		scan.opens.set(i, top.at);
		scan.parenAt = top.at;
	}
	return top.mode ?? "code";
};

const isCommentStart = (source, i) =>
	source.startsWith("//", i) || source.startsWith("/*", i);

const QUOTES = new Set(["'", '"']);

/** The step for a literal or comment starting at `i`, or null for plain code. */
const literalStep = (scan, source, i) => {
	const ch = source[i];
	if (isCommentStart(source, i))
		return { end: commentEnd(scan, source, i), mode: "code" };
	if (QUOTES.has(ch)) {
		const end = matchEnd(STRING, source, i);
		record(scan, i, end, source);
		sawCode(scan, ch, end);
		return { end, mode: "code" };
	}
	if (ch === "`") {
		noteTypeMark(scan, source, i);
		scan.template.push({ at: i, plain: true });
		return { end: i + 1, mode: "template" };
	}
	if (ch !== "/" || !expectsValue(scan, source)) return null;
	const end = matchEnd(REGEX, source, i);
	noteValue(scan, i);
	sawCode(scan, VALUE, end);
	return { end, mode: "code" };
};

/** The step for one character of plain code: brackets are matched. */
const plainStep = (scan, source, i) => {
	const ch = source[i];
	noteTypeMark(scan, source, i);
	if (OPEN[ch]) scan.stack.push({ ch, at: i });
	const mode = CLOSE.has(ch) ? closeBracket(scan, source, i) : "code";
	if (!/\s/.test(ch)) sawCode(scan, ch, i + 1);
	return { end: i + 1, mode };
};

/** The step for JSX in code at `i`, or null for any other code. */
const jsxStep = (scan, source, i) => {
	if (!scan.jsx || !opensElement(scan, source, i)) return null;
	noteValue(scan, i);
	const step = openElement(scan, source, i, "code");
	if (step === null) throw new Unbalanced();
	return step;
};

// One step from `i` in each mode: the index after it, and the mode it leaves.
const STEPS = {
	code: (scan, source, i) =>
		literalStep(scan, source, i) ??
		typeArgumentStep(scan, source, i) ??
		jsxStep(scan, source, i) ??
		plainStep(scan, source, i),
	template: templatePart,
	tag: (scan, source, i) =>
		isCommentStart(source, i)
			? { end: commentEnd(scan, source, i), mode: "tag" }
			: tagStep(scan, source, i),
	text: textStep,
};

const unfinished = (scan, mode) =>
	mode !== "code" || scan.stack.length > 0 || scan.template.length > 0;

/** The scan of JS/TS `source`: its strings (with the calls they sit in), comments, matched
    parentheses and `code`, the source with its comments blanked; `path` tells whether it may hold JSX or types. Throws Unbalanced
    when it cannot be read to a balanced end. */
const scanJs = (source, path) => {
	const scan = {
		strings: [],
		comments: [],
		parens: new Map(),
		opens: new Map(),
		braces: new Map(),
		callees: new Map(),
		templates: new Map(),
		typeMarks: [],
		stack: [],
		template: [],
		prev: "",
		prevEnd: 0,
		parenAt: 0,
		jsx: readsJsx(path),
		typed: /\.[mc]?tsx?$/i.test(path),
	};
	let at = { end: 0, mode: "code" };
	while (at.end < source.length) {
		at = STEPS[at.mode](scan, source, at.end);
		if (at === null) throw new Unbalanced();
	}
	if (unfinished(scan, at.mode)) throw new Unbalanced();
	scan.code = withoutComments(source, scan.comments);
	return scan;
};

const SPACE = /\s/;
const WORD = /[\w$]/;

/** The index `end` moved back over the characters of `code` that `kind` matches: only the
    few just before it are read, however long the file is. */
const backOver = (kind, code, end) => {
	let at = end;
	while (at > 0 && kind.test(code[at - 1])) at--;
	return at;
};

/** The start of the dotted name (`it`, `test . only`) that ends at `end` of `code`, or -1
    when no name does. A name starts with no digit, so `1it` holds the name `it`. */
const nameStart = (code, end) => {
	let start = -1;
	let at = end;
	for (;;) {
		const run = backOver(WORD, code, at);
		const letter = code.slice(run, at).search(/\D/);
		if (letter < 0) return start;
		start = run + letter;
		const dot = backOver(SPACE, code, run);
		if (letter > 0 || code[dot - 1] !== ".") return start;
		at = backOver(SPACE, code, dot - 1);
	}
};

/** True when the name starting at `start` hangs on a dot (`/x/.test`, `a?.it`), never on
    the last one of a spread (`...it`). */
const isMemberAt = (code, start) => {
	const dot = backOver(SPACE, code, start) - 1;
	return code[dot] === "." && !(code[dot - 1] === "." && code[dot - 2] === ".");
};

const isHead = (name) => TEST_HEADS.has(name) || DESCRIBE_HEADS.has(name);

/** The name at `start`..`end` of `code` from its first test or describe name on, and
    whether that hangs on something else (`isFar`): `it.skip` for `vitest.it.skip` and for
    `runner().it.skip`. A name that holds none is kept whole. */
const headed = (code, start, end) => {
	const names = [...code.slice(start, end).matchAll(/[\w$]+/g)];
	const at = Math.max(
		names.findIndex(([name]) => isHead(name)),
		0,
	);
	return {
		name: names
			.slice(at)
			.map(([name]) => name)
			.join("."),
		start: start + (names[at]?.index ?? 0),
		isFar: at > 0 || isMemberAt(code, start),
	};
};

/** The index of the first character that is no space from `at` on in `code`. */
const skipSpace = (code, at) => {
	let i = at;
	while (i < code.length && SPACE.test(code[i])) i++;
	return i;
};

/** Where the next argument after the one that ends at `end` starts, or -1. */
const nextArgument = ({ code }, end) => {
	const comma = skipSpace(code, end);
	return code[comma] === "," ? skipSpace(code, comma + 1) : -1;
};

const FUNCTION =
	/(?:async\b\s*)?(?:(function\b|[A-Za-z_$][\w$]*\s*=>|<)|\()|((?!(?:true|false|null|undefined|this|super)\b)[A-Za-z_$][\w$]*\s*[,)])/y;

/** True when a function is written at `at`, or a plain name, which may hold one. */
const isFunctionAt = ({ code, parens }, at) => {
	FUNCTION.lastIndex = Math.max(at, 0);
	const found = at < 0 ? null : FUNCTION.exec(code);
	if (found === null) return false;
	if (found[1] !== undefined || found[2] !== undefined) return true;
	const close = parens.get(FUNCTION.lastIndex - 1);
	return /^\s*(?:=>|:)/.test(code.slice(close + 1, close + 200));
};

/** True when a function follows the argument that ends at `end`: next, or after an options
    object written in place. */
const isFollowed = (scan, end) => {
	const next = nextArgument(scan, end);
	if (isFunctionAt(scan, next)) return true;
	const close = scan.braces.get(next);
	return (
		close !== undefined && isFunctionAt(scan, nextArgument(scan, close + 1))
	);
};

/** Where the callee ending at `at` starts once an `.each(…)` table or a tagged
    template just before it is stepped over. */
const tableStart = (scan, at) => {
	if (scan.code[at - 1] === ")") return scan.opens.get(at - 1) ?? at;
	if (scan.code[at - 1] === "`") return scan.templates.get(at) ?? at;
	return at;
};

/** Where the code before `end` ends once white space, comments and a type argument list
    are stepped back over, and whether that list is surely one (there are none in
    JavaScript). */
const beforeTypes = (scan, end) => {
	const at = backOver(SPACE, scan.code, end);
	const list = typeArgumentsBefore(scan, scan.code, at);
	return list === null
		? { at, sure: true }
		: { at: list.start, sure: list.sure && scan.typed };
};

/** True when reading `callee` wrongly could hide a test, invent one or change its skip. */
const mattersToTests = (callee) =>
	(!callee.isFar && registersTest(callee)) || skipKind(callee) !== false;

/** The callee of the call whose `(` is at `open`: `{ name, start, isFar }` (headed),
    stepping over an `.each(…)` table or tagged template before the parenthesis and the
    type arguments of either call; null when none. Throws Unbalanced when a
    test's or a skip's name may be either a callee with type arguments or a compared
    value. */
const readCallee = (scan, open) => {
	const call = beforeTypes(scan, open);
	const table = beforeTypes(scan, tableStart(scan, call.at));
	const end = backOver(SPACE, scan.code, table.at);
	const start = nameStart(scan.code, end);
	if (start < 0) return null;
	const callee = headed(scan.code, start, end);
	const sure = call.sure && table.sure;
	if (!sure && mattersToTests(callee)) throw new Unbalanced();
	return callee;
};

/** readCallee's answer, read once per call of a scan: scanTests asks for many titles. */
const calleeOf = (scan, open) => {
	if (!scan.callees.has(open)) scan.callees.set(open, readCallee(scan, open));
	return scan.callees.get(open);
};

const partsOf = (callee) => callee.name.split(".");

/** How `callee` skips its test: `"unconditional"`, `"conditional"` or false. */
const skipKind = (callee) =>
	callee === null ? false : skipOfName(partsOf(callee));

/** The index of every line's start in the scanned `source`, found once per scan. */
const lineStarts = (scan, source) => {
	if (scan.lineStarts === undefined) {
		scan.lineStarts = [0];
		for (const { index } of source.matchAll(/\n/g))
			scan.lineStarts.push(index + 1);
	}
	return scan.lineStarts;
};

/** The 1-based line of `index`: how many lines start at or before it. */
const lineOf = (scan, source, index) => {
	const starts = lineStarts(scan, source);
	let low = 0;
	let high = starts.length;
	while (low < high) {
		const middle = (low + high) >> 1;
		if (starts[middle] <= index) low = middle + 1;
		else high = middle;
	}
	return low;
};

/** True when `callee` registers a test (`it`, `test.only`, `it.concurrent.skip`, …). */
const registersTest = (callee) => isTestName(partsOf(callee));

/** True when `callee` groups tests (`describe`, `describe.skip`, `test.describe.serial`,
    …). */
const groupsTests = (callee) => isGroupName(partsOf(callee));

/** The callee of the call that `str` is the first argument of, or null. A name on anything
    Odin does not know (`runner().it(…)`) counts only when a function follows: without one
    it is a method like any other (`/x/.test("a")`). */
const titledCallee = (scan, str) => {
	const open = str.parents.at(-1);
	if (open === undefined || scan.code.slice(open + 1, str.start).trim() !== "")
		return null;
	const callee = calleeOf(scan, open);
	if (callee === null) return null;
	return callee.isFar && !isFollowed(scan, str.end) ? null : { callee, open };
};

/** True when `str` is the title of a call that groups tests (a describe). */
const isGroupTitle = (scan, str) => {
	const titled = titledCallee(scan, str);
	return titled !== null && groupsTests(titled.callee);
};

/** The test call that `str` is the title of, or null when it is no test call's first
    argument. */
const callOf = (scan, source, str) => {
	const titled = titledCallee(scan, str);
	if (titled === null || !registersTest(titled.callee)) return null;
	const { callee, open } = titled;
	const end = scan.parens.get(open) + 1;
	const outer = str.parents.slice(0, -1).map((p) => calleeOf(scan, p));
	return {
		ok: true,
		found: true,
		lines: [lineOf(scan, source, callee.start), lineOf(scan, source, end)],
		text: source.slice(callee.start, end),
		skipped: strongest([callee, ...outer].map(skipKind)),
	};
};

/** The strings of a scanned file by how they are written, grouped once per scan. */
const stringsByRaw = (scan) => {
	if (scan.byRaw === undefined) {
		scan.byRaw = new Map();
		for (const str of scan.strings) {
			if (!scan.byRaw.has(str.raw)) scan.byRaw.set(str.raw, []);
			scan.byRaw.get(str.raw).push(str);
		}
	}
	return scan.byRaw;
};

/** The strings of a scanned file that are `title` as a whole, in source order. */
const titlesOf = (scan, title) => {
	const byRaw = stringsByRaw(scan);
	const ways = new Set([
		title,
		...["'", '"', "`"].map((quote) => escapedFor(title, quote)),
	]);
	return [...ways]
		.flatMap((raw) => byRaw.get(raw) ?? [])
		.filter((s) => isWrittenTitle(s, title))
		.sort((a, b) => a.start - b.start);
};

const findJs = (scan, source, title) => {
	const titles = titlesOf(scan, title);
	const calls = titles.map((s) => callOf(scan, source, s)).filter(Boolean);
	const live = calls.find((c) => !c.skipped) ?? calls[0];
	if (live) return live;
	const commented = scan.comments.some(({ text }) => text.includes(title));
	const group = titles.some((s) => isGroupTitle(scan, s));
	return {
		ok: true,
		found: false,
		commented,
		...(group ? { describe: true } : {}),
	};
};

/** `read()`, or `{ ok: false }` when the source cannot be read to a balanced end. */
const balanced = (read) => {
	try {
		return read();
	} catch (error) {
		if (error instanceof Unbalanced) return { ok: false };
		throw error;
	}
};

const locateJs = (source, title, path) =>
	balanced(() => findJs(scanJs(source, path), source, title));

/** The JS/TS `source` of the file at `path` scanned once for many questions: `{ ok:
    true, titles(), locate(title) }`, `titles` every title locateTest places as a test (as
    written, each once) and `locate` its answer for one, or `{ ok: false }` when it cannot
    be scanned. For the comparison with the syntax tree facts (facts/js-compare.mjs). */
export const scanTests = (source, path) =>
	balanced(() => {
		const scan = scanJs(source, path);
		const locate = (title) => balanced(() => findJs(scan, source, title));
		const isTest = (str) => {
			const call = balanced(() => callOf(scan, source, str) ?? { ok: true });
			return call.found === true || !call.ok;
		};
		const titles = () => [
			...new Set(scan.strings.filter(isTest).map((str) => str.raw)),
		];
		return { ok: true, titles, locate };
	});

// ---- what stands around a test ----

/** The decorators and `pytestmark` statements of the `class` at line `at`. */
const classMarks = (lines, at) => {
	const header = headerEnd(lines, at);
	const first = lines.findIndex((line, i) => i > header && isCode(line));
	const body = [header + 1, bodyEnd(lines, at)];
	return [
		...lines.slice(decoratorStart(lines, at), at).filter(isCode),
		...(first < 0 ? [] : pytestmarksIn(lines, body, indentOf(lines[first]))),
	];
};

const PY_BLOCK =
	/^\s*(?:async\s+)?(?:for|while|if|elif|else|try|except|finally|with|match|case)\b/;

/** True when the `def` at line `at` stands in a block that is no class (a loop, an `if`). */
const isInPythonBlock = (lines, at) => {
	let bound = indentOf(lines[at]);
	for (let i = at - 1; i >= 0 && bound > 0; i--) {
		if (!isCode(lines[i]) || indentOf(lines[i]) >= bound) continue;
		if (PY_BLOCK.test(lines[i])) return true;
		bound = indentOf(lines[i]);
	}
	return false;
};

const pythonFrame = (source, nodeId) => {
	const lines = source.split(/\r?\n/);
	const defs = defLines(lines, nodeId);
	if (defs.length === 0) return { copies: 0, around: "" };
	const [at] = defs;
	const around = [
		...pytestmarksIn(lines, [0, lines.length - 1], 0),
		...enclosingClassLines(lines, at).flatMap((c) => classMarks(lines, c)),
	].join("\n");
	const own = lines.slice(decoratorStart(lines, at), at).join("\n");
	const inBlock = isInPythonBlock(lines, at) ? IN_BLOCK : undefined;
	const isLiteral = isLiteralPythonMarks(`${around}\n${own}`);
	return {
		copies: defs.length,
		around,
		unseen: isLiteral ? inBlock : IN_TABLE,
		inBlock,
	};
};

/** The `.each(…)` or tagged template table of the call whose `(` is at `open`, "" for
    none (a `skipIf(…)` condition is none). */
const tableOf = (scan, source, { open, callee }) => {
	if (!/\.(?:each|for)$/.test(callee.name)) return "";
	const { at } = beforeTypes(scan, open);
	return source.slice(tableStart(scan, at), at);
};

/** True when the statement starting at `start` is the body of a loop or an `if` with no
    braces. */
const isUnbraced = (scan, start) => {
	const at = scan.code.slice(0, start).trimEnd().length;
	if (scan.code[at - 1] !== ")") return false;
	const header = scan.code.slice(0, tableStart(scan, at));
	return /\b(?:for|for\s+await|while|if)\s*$/.test(header);
};

/** True when bracket `at` of `brackets` is a describe's call or the body right in it. */
const isDescribeBracket = (brackets, describes) => (bracket, at) =>
	describes.has(bracket.at) ||
	(bracket.ch === "{" && describes.has(brackets[at - 1]?.at));

/** Why the text of the test call `calls[0]` and its describes does not show all it runs
    over, or undefined. */
const unseenIn = (scan, source, brackets, calls) => {
	if (calls.some((c) => !isLiteralJsTable(tableOf(scan, source, c))))
		return IN_TABLE;
	const describes = new Set(
		calls.filter(({ callee }) => groupsTests(callee)).map(({ open }) => open),
	);
	const isPlain =
		brackets.every(isDescribeBracket(brackets, describes)) &&
		!calls.some(({ callee }) => isUnbraced(scan, callee.start));
	return isPlain ? undefined : IN_BLOCK;
};

const jsFrame = (source, title, path) => {
	const scan = scanJs(source, path);
	const tests = titlesOf(scan, title).filter((s) => callOf(scan, source, s));
	if (tests.length === 0) return { copies: 0, around: "" };
	const [{ parents, brackets }] = tests;
	const calls = parents
		.map((open) => ({ open, callee: calleeOf(scan, open) }))
		.filter(({ callee }) => callee !== null);
	return {
		copies: tests.length,
		around: calls
			.slice(0, -1)
			.map(({ open, callee }) => source.slice(callee.start, open))
			.join("\n"),
		unseen: unseenIn(scan, source, brackets.slice(0, -1), calls),
	};
};

/** What locateTest's text leaves out of the test `title` in a file it can read: how many
    tests hold that title (`copies`), the marks and tables `around` the first one (a
    `describe.each(…)` or `describe.skip` callee, a class's decorators, `pytestmark`), and
    `unseen`, why neither text shows all it runs over (a table held in a variable, a loop
    or callback that makes it), undefined when they do. A Python one also says whether a
    block makes it (`inBlock`), for a table the facts can tell (framePython). */
export const testFrame = (source, title, path) =>
	isPython(path) ? pythonFrame(source, title) : jsFrame(source, title, path);

/** Where the test `title` (a pytest node id in a `.py` file) sits in `source` of the file
    at `path`: `{ ok: true, found: true, lines: [first, last], text, skipped }`,
    `{ ok: true, found: false, commented?, describe? }`, or `{ ok: false }` when a JS/TS file cannot
    be scanned to a balanced end. Lines are 1-based. */
export const locateTest = (source, title, path) =>
	isPython(path) ? locatePython(source, title) : locateJs(source, title, path);
