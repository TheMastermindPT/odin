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
// its callee (`it`, `test.only`, or the `it.each(…)` table before it) to its closing
// parenthesis, found by a scan that knows strings, comments, template literals and
// regular expressions. It is skipped when its callee or an enclosing call's is `.skip`,
// `.todo`, `.fixme`, `.skipIf(…)` or `.runIf(…)`, or `xit` / `xtest` / `xdescribe`. A
// title found only inside a comment is `commented`. A file the scan cannot balance is
// `{ ok: false }`, never a test that is absent.
//
// `skipped` is false, `"conditional"` (`skipIf`, `runIf`, `mark.skipif`) or
// `"unconditional"` (every other skip, `mark.xfail` included).
//
// Importable (pure): locateTest.

import {
	enclosingClasses,
	enclosingClassLines,
	indentOf,
	isPython,
	PY_DEF,
} from "./test-titles.mjs";

// ---- Python ----

const PY_SKIP = /^[ \t]*@(?:pytest\.)?mark\.(skip|skipif|xfail)\b/;
const PY_MARK = /\bmark\.(skip|skipif|xfail)\b/g;
const PYTESTMARK = /^[ \t]*pytestmark[ \t]*=/;

/** The strongest of skip kinds: `"unconditional"` over `"conditional"` over false. */
const strongest = (kinds) =>
	["unconditional", "conditional"].find((k) => kinds.includes(k)) ?? false;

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

/** The skip kinds of the `pytestmark = …` statements at `indent` in lines `from..to`. */
const pytestmarkKinds = (lines, [from, to], indent) =>
	lines.slice(from, to + 1).flatMap((line, k) => {
		if (!PYTESTMARK.test(line) || indentOf(line) !== indent) return [];
		const marks = statementAt(lines, from + k).matchAll(PY_MARK);
		return [...marks].map((m) => markKind(m[1]));
	});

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
const REGEX_AFTER = new Set([..."(,=:[!&|?{};+-*%<>~^"]);
const REGEX_WORDS = new Set([
	"return",
	"typeof",
	"case",
	"do",
	"else",
	"in",
	"of",
	"new",
	"delete",
	"void",
	"throw",
	"yield",
	"await",
]);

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

/** True when a `/` at `i` starts a regular expression, by what code came before it. */
const startsRegex = (scan, source, i) => {
	if (scan.prev === "") return true;
	if (REGEX_AFTER.has(scan.prev)) return true;
	const word = /([A-Za-z_$][\w$]*)\s*$/.exec(source.slice(0, i));
	return (
		word !== null && REGEX_WORDS.has(word[1]) && scan.prev === word[1].at(-1)
	);
};

/** The end of the comment at `i` (`//` or a block), recording it in `scan`. */
const commentEnd = (scan, source, i) => {
	const block = source[i + 1] === "*";
	const stop = block ? source.indexOf("*/", i + 2) : source.indexOf("\n", i);
	if (block && stop < 0) throw new Unbalanced();
	const end = stop < 0 ? source.length : stop + (block ? 2 : 0);
	scan.comments.push(source.slice(i, end));
	return end;
};

const record = (scan, start, end, source) => {
	scan.strings.push({
		start,
		end,
		quote: source[start],
		raw: source.slice(start + 1, end - 1),
		parents: scan.stack.filter((b) => b.ch === "(").map((b) => b.at),
	});
};

/** Close the template literal whose backtick is at `j`. */
const endTemplate = (scan, source, j) => {
	const start = scan.template.pop();
	if (start.plain) record(scan, start.at, j + 1, source);
	scan.prev = "`";
	return { end: j + 1, inTemplate: false };
};

/** Read a template literal from `i` (just past its backtick) to its end or a `${`. */
const templatePart = (scan, source, i) => {
	const j = matchEnd(TEMPLATE_TEXT, source, i);
	if (j >= source.length) throw new Unbalanced();
	if (source[j] === "`") return endTemplate(scan, source, j);
	scan.template.at(-1).plain = false;
	scan.stack.push({ ch: "${", at: j });
	return { end: j + 2, inTemplate: false };
};

/** Handle a closing bracket at `i`; returns true when it reopens a template. */
const closeBracket = (scan, source, i) => {
	const top = scan.stack.pop();
	if (top === undefined) throw new Unbalanced();
	if (top.ch === "${" && source[i] === "}") return true;
	if (OPEN[top.ch] !== source[i]) throw new Unbalanced();
	if (top.ch === "(") scan.parens.set(top.at, i);
	return false;
};

const isCommentStart = (source, i) =>
	source.startsWith("//", i) || source.startsWith("/*", i);

const QUOTES = new Set(["'", '"']);

/** The step for a literal or comment starting at `i`, or null for plain code. */
const literalStep = (scan, source, i) => {
	const ch = source[i];
	if (isCommentStart(source, i)) return { end: commentEnd(scan, source, i) };
	if (QUOTES.has(ch)) {
		const end = matchEnd(STRING, source, i);
		record(scan, i, end, source);
		scan.prev = ch;
		return { end };
	}
	if (ch === "`") {
		scan.template.push({ at: i, plain: true });
		return { end: i + 1, inTemplate: true };
	}
	if (ch !== "/" || !startsRegex(scan, source, i)) return null;
	scan.prev = "/";
	return { end: matchEnd(REGEX, source, i) };
};

/** The step for one character of plain code: brackets are matched. */
const plainStep = (scan, source, i) => {
	const ch = source[i];
	if (OPEN[ch]) scan.stack.push({ ch, at: i });
	const resumes = CLOSE.has(ch) && closeBracket(scan, source, i);
	if (!/\s/.test(ch)) scan.prev = ch;
	return { end: i + 1, inTemplate: resumes };
};

/** One step of code at `i`: the index after it, and whether a template resumes. */
const codeStep = (scan, source, i) =>
	literalStep(scan, source, i) ?? plainStep(scan, source, i);

const unfinished = (scan, inTemplate) =>
	inTemplate || scan.stack.length > 0 || scan.template.length > 0;

/** The scan of JS/TS `source`: its strings (with the calls they sit in), comments and
    matched parentheses; throws Unbalanced when it cannot be read to a balanced end. */
const scanJs = (source) => {
	const scan = {
		strings: [],
		comments: [],
		parens: new Map(),
		stack: [],
		template: [],
		prev: "",
	};
	let i = 0;
	let inTemplate = false;
	while (i < source.length) {
		const step = inTemplate
			? templatePart(scan, source, i)
			: codeStep(scan, source, i);
		i = step.end;
		inTemplate = step.inTemplate;
	}
	if (unfinished(scan, inTemplate)) throw new Unbalanced();
	return scan;
};

const CALLEE = /([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*$/;

/** Where the callee ending at `at` starts once an `.each(…)` table or a tagged
    template just before it is stepped over. */
const tableStart = (scan, source, at) => {
	if (source[at - 1] === ")")
		return [...scan.parens].find(([, close]) => close === at - 1)?.[0] ?? at;
	if (source[at - 1] === "`")
		return scan.strings.find((s) => s.end === at)?.start ?? at;
	return at;
};

/** The callee of the call whose `(` is at `open`: `{ name, start }`, stepping over an
    `.each(…)` table or tagged template before the parenthesis; null when none. */
const calleeOf = (scan, source, open) => {
	const at = tableStart(scan, source, source.slice(0, open).trimEnd().length);
	const m = CALLEE.exec(source.slice(0, at));
	return m ? { name: m[1].replace(/\s+/g, ""), start: at - m[0].length } : null;
};

// `runIf` turns the test off when its condition is false, so any conditional run counts.
const SKIP_PART = new Map([
	["skip", "unconditional"],
	["todo", "unconditional"],
	["fixme", "unconditional"],
	["skipIf", "conditional"],
	["runIf", "conditional"],
]);
const SKIP_HEAD = new Set(["xit", "xtest", "xdescribe"]);

/** How `callee` skips its test: `"unconditional"`, `"conditional"` or false. */
const skipKind = (callee) => {
	const parts = callee?.name.split(".") ?? [];
	if (SKIP_HEAD.has(parts[0])) return "unconditional";
	return strongest(parts.map((p) => SKIP_PART.get(p)));
};

const lineOf = (source, index) => source.slice(0, index).split("\n").length;

// A call registers a test only through one of these names, each modifier after it one of
// TEST_MODIFIERS: `describe`, `console.log`, `expect(x).toBe`, `test.describe`,
// `test.step`, `test.use` and the hooks never hold a test title.
const TEST_HEADS = new Set([
	"it",
	"test",
	"xit",
	"xtest",
	"fit",
	"ftest",
	"specify",
]);
const TEST_MODIFIERS = new Set([
	"skip",
	"only",
	"each",
	"for",
	"todo",
	"fixme",
	"concurrent",
	"sequential",
	"fails",
	"skipIf",
	"runIf",
]);

/** True when `callee` registers a test (`it`, `test.only`, `it.concurrent.skip`, …). */
const registersTest = (callee) => {
	const [head, ...modifiers] = callee.name.split(".");
	return TEST_HEADS.has(head) && modifiers.every((m) => TEST_MODIFIERS.has(m));
};

/** The test call that `str` is the title of, or null when it is no test call's first
    argument. */
const callOf = (scan, source, str) => {
	const open = str.parents.at(-1);
	if (open === undefined || source.slice(open + 1, str.start).trim() !== "")
		return null;
	const callee = calleeOf(scan, source, open);
	if (callee === null || !registersTest(callee)) return null;
	const end = scan.parens.get(open) + 1;
	const outer = str.parents.slice(0, -1).map((p) => calleeOf(scan, source, p));
	return {
		ok: true,
		found: true,
		lines: [lineOf(source, callee.start), lineOf(source, end)],
		text: source.slice(callee.start, end),
		skipped: strongest([callee, ...outer].map(skipKind)),
	};
};

const escapedFor = (title, quote) =>
	title.replaceAll("\\", "\\\\").replaceAll(quote, `\\${quote}`);

const locateJs = (source, title) => {
	let scan;
	try {
		scan = scanJs(source);
	} catch (error) {
		if (error instanceof Unbalanced) return { ok: false };
		throw error;
	}
	const calls = scan.strings
		.filter((s) => s.raw === escapedFor(title, s.quote) || s.raw === title)
		.map((s) => callOf(scan, source, s))
		.filter(Boolean);
	const live = calls.find((c) => !c.skipped) ?? calls[0];
	if (live) return live;
	const commented = scan.comments.some((c) => c.includes(title));
	return { ok: true, found: false, commented };
};

/** Where the test `title` (a pytest node id in a `.py` file) sits in `source` of the file
    at `path`: `{ ok: true, found: true, lines: [first, last], text, skipped }`,
    `{ ok: true, found: false, commented? }`, or `{ ok: false }` when a JS/TS file cannot
    be scanned to a balanced end. Lines are 1-based. */
export const locateTest = (source, title, path) =>
	isPython(path) ? locatePython(source, title) : locateJs(source, title);
