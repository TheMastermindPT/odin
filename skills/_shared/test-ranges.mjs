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
// Importable (pure): locateTest, testFrame.

import {
	openElement,
	opensElement,
	readsJsx,
	tagStep,
	textStep,
	typeArgumentStep,
} from "./jsx-scan.mjs";
import { isLiteralJsTable, isLiteralPythonMarks } from "./test-tables.mjs";
import {
	enclosingClasses,
	enclosingClassLines,
	indentOf,
	isPython,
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
	scan.comments.push(source.slice(i, end));
	return end;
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
	if (top.ch === "(") {
		scan.parens.set(top.at, i);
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

/** The scan of JS/TS `source`: its strings (with the calls they sit in), comments and
    matched parentheses; `path` tells whether it may hold JSX or types. Throws Unbalanced
    when it cannot be read to a balanced end. */
const scanJs = (source, path) => {
	const scan = {
		strings: [],
		comments: [],
		parens: new Map(),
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
	return scan;
};

const CALLEE = /([A-Za-z_$][\w$]*(?:\s*\.\s*[A-Za-z_$][\w$]*)*)\s*$/;

/** Where the callee ending at `at` starts once an `.each(…)` table or a tagged
    template just before it is stepped over. */
const tableStart = (scan, source, at) => {
	if (source[at - 1] === ")")
		return [...scan.parens].find(([, close]) => close === at - 1)?.[0] ?? at;
	if (source[at - 1] === "`") return scan.templates.get(at) ?? at;
	return at;
};

/** Where the code before `end` ends once white space and a type argument list are stepped
    back over, and whether that list is surely one (there are none in JavaScript). */
const beforeTypes = (scan, source, end) => {
	const at = source.slice(0, end).trimEnd().length;
	const list = typeArgumentsBefore(scan, source, at);
	return list === null
		? { at, sure: true }
		: { at: list.start, sure: list.sure && scan.typed };
};

/** True when reading `callee` wrongly could hide a test, invent one or change its skip. */
const mattersToTests = (callee) =>
	registersTest(callee) || skipKind(callee) !== false;

/** The callee of the call whose `(` is at `open`: `{ name, start }`, stepping over an
    `.each(…)` table or tagged template before the parenthesis and the type arguments of
    either call; null when none. Throws Unbalanced when a test's or a skip's name may be
    either a callee with type arguments or a compared value. */
const calleeOf = (scan, source, open) => {
	const call = beforeTypes(scan, source, open);
	const table = beforeTypes(scan, source, tableStart(scan, source, call.at));
	const m = CALLEE.exec(source.slice(0, table.at));
	if (m === null) return null;
	const callee = {
		name: m[1].replace(/\s+/g, ""),
		start: table.at - m[0].length,
	};
	const sure = call.sure && table.sure;
	if (!sure && mattersToTests(callee)) throw new Unbalanced();
	return callee;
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

// A call groups tests (never is one) through these names, or `test.describe`, each
// modifier after it one of TEST_MODIFIERS or DESCRIBE_MODIFIERS.
const DESCRIBE_HEADS = new Set([
	"describe",
	"xdescribe",
	"fdescribe",
	"suite",
	"context",
]);
const DESCRIBE_MODIFIERS = new Set(["parallel", "serial", "shuffle"]);

/** True when `callee` groups tests (`describe`, `describe.skip`, `test.describe.serial`,
    …). */
const groupsTests = (callee) => {
	const parts = callee.name.split(".");
	const at = parts[0] === "test" && parts[1] === "describe" ? 2 : 1;
	const head = at === 2 || DESCRIBE_HEADS.has(parts[0]);
	return (
		head &&
		parts
			.slice(at)
			.every((m) => TEST_MODIFIERS.has(m) || DESCRIBE_MODIFIERS.has(m))
	);
};

/** The callee of the call that `str` is the first argument of, or null. */
const titledCallee = (scan, source, str) => {
	const open = str.parents.at(-1);
	if (open === undefined || source.slice(open + 1, str.start).trim() !== "")
		return null;
	const callee = calleeOf(scan, source, open);
	return callee === null ? null : { callee, open };
};

/** True when `str` is the title of a call that groups tests (a describe). */
const isGroupTitle = (scan, source, str) => {
	const titled = titledCallee(scan, source, str);
	return titled !== null && groupsTests(titled.callee);
};

/** The test call that `str` is the title of, or null when it is no test call's first
    argument. */
const callOf = (scan, source, str) => {
	const titled = titledCallee(scan, source, str);
	if (titled === null || !registersTest(titled.callee)) return null;
	const { callee, open } = titled;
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

/** The strings of a scanned file that are `title` as a whole. */
const titlesOf = (scan, title) =>
	scan.strings.filter(
		(s) => s.raw === escapedFor(title, s.quote) || s.raw === title,
	);

const findJs = (source, title, path) => {
	const scan = scanJs(source, path);
	const titles = titlesOf(scan, title);
	const calls = titles.map((s) => callOf(scan, source, s)).filter(Boolean);
	const live = calls.find((c) => !c.skipped) ?? calls[0];
	if (live) return live;
	const commented = scan.comments.some((c) => c.includes(title));
	const group = titles.some((s) => isGroupTitle(scan, source, s));
	return {
		ok: true,
		found: false,
		commented,
		...(group ? { describe: true } : {}),
	};
};

const locateJs = (source, title, path) => {
	try {
		return findJs(source, title, path);
	} catch (error) {
		if (error instanceof Unbalanced) return { ok: false };
		throw error;
	}
};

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

const IN_TABLE = "its table is not written out in place";
const IN_BLOCK = "it is made inside a loop or another block";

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
	};
};

/** The `.each(…)` or tagged template table of the call whose `(` is at `open`, "" for
    none (a `skipIf(…)` condition is none). */
const tableOf = (scan, source, { open, callee }) => {
	if (!/\.(?:each|for)$/.test(callee.name)) return "";
	const { at } = beforeTypes(scan, source, open);
	return source.slice(tableStart(scan, source, at), at);
};

/** True when the statement starting at `start` is the body of a loop or an `if` with no
    braces. */
const isUnbraced = (scan, source, start) => {
	const at = source.slice(0, start).trimEnd().length;
	if (source[at - 1] !== ")") return false;
	const header = source.slice(0, tableStart(scan, source, at));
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
		!calls.some(({ callee }) => isUnbraced(scan, source, callee.start));
	return isPlain ? undefined : IN_BLOCK;
};

const jsFrame = (source, title, path) => {
	const scan = scanJs(source, path);
	const tests = titlesOf(scan, title).filter((s) => callOf(scan, source, s));
	if (tests.length === 0) return { copies: 0, around: "" };
	const [{ parents, brackets }] = tests;
	const calls = parents
		.map((open) => ({ open, callee: calleeOf(scan, source, open) }))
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
    or callback that makes it), undefined when they do. */
export const testFrame = (source, title, path) =>
	isPython(path) ? pythonFrame(source, title) : jsFrame(source, title, path);

/** Where the test `title` (a pytest node id in a `.py` file) sits in `source` of the file
    at `path`: `{ ok: true, found: true, lines: [first, last], text, skipped }`,
    `{ ok: true, found: false, commented?, describe? }`, or `{ ok: false }` when a JS/TS file cannot
    be scanned to a balanced end. Lines are 1-based. */
export const locateTest = (source, title, path) =>
	isPython(path) ? locatePython(source, title) : locateJs(source, title, path);
