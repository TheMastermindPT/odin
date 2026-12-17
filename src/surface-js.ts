// surface-js.ts: a small JS/TS lexer for the light parsers of `odin surface`
// (surface-names.ts), so they read code and never text that only looks like code.
//   maskJs   the module's text with each comment and each template literal's text
//            blanked to spaces (newlines kept, so every offset and line stays put).
//            Strings ('...', "...") and regex literals are skipped whole, so a `/*`,
//            `//` or quote inside one never opens anything; a quote no other closes
//            before its line ends is text (JSX `don't`). A `/` is a regex when a
//            value can start there (skills/_shared/value-position.mjs, the one owner
//            of that rule) and it is no JSX tag's slash (`</p>`, `{x} />`); else a
//            division.
//   lexJs    maskJs, and the bare text (string bodies blanked too, and each regex
//            literal written as `"` and spaces, so its delimiters never read as a
//            division joining two lines), and whether the scan was unsure: an
//            unterminated block comment, string at the end, or template, template
//            text holding a line that starts with `export` (a backtick in JSX text
//            may have swallowed code), or a `/*` right after text where no comment
//            can start (JSX text such as `src/*.ts`).
// It never runs or imports the module.

import { expectsValue } from "../skills/_shared/value-position.mjs";

const WORD = /^[\w$]$/;
const SPACE = /^\s$/;
/** A character a block comment may follow in code; after any other (`src/*`, `**\/*`)
    the `/*` is more likely JSX text than a comment, so the read is unsure. */
const COMMENT_AFTER = /^[\s([{},;=:)\]]?$/;

/** The scan of one module's text: where it is, the output characters, the brace
    depth at each open template hole (`${`), innermost last, the open parentheses and
    the `(` of the last closed ones, and whether any of it could not be read for sure (an unterminated comment, string or template, or a
    `/*` where no comment can start). */
type Scan = {
	readonly text: string;
	readonly out: string[];
	readonly holes: number[];
	readonly parens: number[];
	parenAt: number;
	/** True to blank string and regex bodies too. */
	readonly bare: boolean;
	depth: number;
	at: number;
	unsure: boolean;
};

/** A run of offsets, `to` excluded. */
type Span = { readonly from: number; readonly to: number };

const charAt = (scan: Scan, offset: number): string => scan.text[offset] ?? "";

const blank = (scan: Scan, span: Span): void => {
	for (let i = span.from; i < span.to; i += 1)
		if (scan.out[i] !== "\n") scan.out[i] = " ";
};

/** Moves past the string literal opening at the cursor. A JS quoted string holds no
    raw line break, so a quote with none closing it before one is text (JSX text such as
    `don't`): the cursor goes back to just past it. One left open at the end makes the
    scan unsure. */
const skipString = (scan: Scan): void => {
	const quote = charAt(scan, scan.at);
	const from = scan.at + 1;
	scan.at = from;
	while (scan.at < scan.text.length) {
		const ch = charAt(scan, scan.at);
		if (ch === quote) {
			scan.at += 1;
			return;
		}
		if (ch === "\n") {
			scan.at = from;
			return;
		}
		scan.at += ch === "\\" ? 2 : 1;
	}
	scan.unsure = true;
};

/** Moves past the regex literal opening at the cursor and its flags; false, with the
    cursor kept, when a line break comes first (then it was no regex). */
const skipRegex = (scan: Scan): boolean => {
	const close = regexClose(scan);
	if (close < 0) return false;
	scan.at = close + 1;
	while (WORD.test(charAt(scan, scan.at))) scan.at += 1;
	return true;
};

/** The offset of the `/` closing the regex body that opens at the cursor (one inside a
    `[...]` class never closes it), or -1 when a line break comes first. */
const regexClose = (scan: Scan): number => {
	let inClass = false;
	for (let i = scan.at + 1; i < scan.text.length; i += 1) {
		const ch = charAt(scan, i);
		if (ch === "\n") return -1;
		if (ch === "/" && !inClass) return i;
		if (ch === "\\") i += 1;
		inClass = ch === "[" || (inClass && ch !== "]");
	}
	return -1;
};

/** True when the `/` at the cursor starts a regex: a value can start there
    (value-position.mjs), and it is no JSX tag's slash (`</p>`, `{x} />`). */
const startsRegex = (scan: Scan): boolean => {
	let i = scan.at - 1;
	while (i >= 0 && SPACE.test(scan.out[i] ?? "")) i -= 1;
	if (i >= 0 && isTagSlash(scan, i)) return false;
	const prev = {
		prev: scan.out[i] ?? "",
		prevEnd: i + 1,
		parenAt: scan.parenAt,
	};
	return expectsValue(prev, scan.text);
};

/** True when the `/` at the cursor, with the last code before it at `i`, is a JSX
    tag's slash: right after `<` (`</p>`), or `/>` after `}` (`{x} />`). */
const isTagSlash = (scan: Scan, i: number): boolean => {
	const before = scan.out[i] ?? "";
	if (before === "<") return i === scan.at - 1;
	return before === "}" && charAt(scan, scan.at + 1) === ">";
};

/** A line of blanked template text that starts with `export`: more likely a backtick
    in JSX text that swallowed code than a template, so the read is unsure. */
const EXPORT_LINE = /(?:^|\n)[ \t]*export\b/;

/** Blanks template text from the cursor (just past a backtick or a hole's `}`) up to
    the closing backtick or the next `${`, and moves past that. */
const runTemplate = (scan: Scan): void => {
	const from = scan.at;
	while (scan.at < scan.text.length) {
		const ch = charAt(scan, scan.at);
		const hole = ch === "$" && charAt(scan, scan.at + 1) === "{";
		if (ch === "`" || hole) {
			blankTemplate(scan, { from, to: scan.at });
			if (hole) scan.holes.push(scan.depth);
			scan.at += hole ? 2 : 1;
			return;
		}
		scan.at += ch === "\\" ? 2 : 1;
	}
	blankTemplate(scan, { from, to: scan.text.length });
	scan.unsure = true;
};

/** Blanks a span of template text; one holding an `export` line makes the scan
    unsure. */
const blankTemplate = (scan: Scan, span: Span): void => {
	if (EXPORT_LINE.test(scan.text.slice(span.from, span.to))) scan.unsure = true;
	blank(scan, span);
};

/** The offset where the line comment at the cursor ends: its line break, or the end. */
const lineCommentEnd = (scan: Scan): number => {
	const end = scan.text.indexOf("\n", scan.at + 2);
	return end < 0 ? scan.text.length : end;
};

/** The offset past the block comment at the cursor, or the end when it never closes.
    One that never closes, or opens where no comment can, makes the scan unsure. */
const blockCommentEnd = (scan: Scan): number => {
	if (!COMMENT_AFTER.test(charAt(scan, scan.at - 1))) scan.unsure = true;
	const end = scan.text.indexOf("*/", scan.at + 2);
	if (end >= 0) return end + 2;
	scan.unsure = true;
	return scan.text.length;
};

/** Moves past a comment at the cursor, blanked; false when none starts there. */
const skipComment = (scan: Scan): boolean => {
	const opener = scan.text.slice(scan.at, scan.at + 2);
	if (opener !== "//" && opener !== "/*") return false;
	const to = opener === "//" ? lineCommentEnd(scan) : blockCommentEnd(scan);
	blank(scan, { from: scan.at, to });
	scan.at = to;
	return true;
};

/** Moves past a brace at the cursor, closing a template hole when it is one. */
const onBrace = (scan: Scan): void => {
	const closesHole =
		charAt(scan, scan.at) === "}" && scan.holes.at(-1) === scan.depth;
	scan.at += 1;
	if (closesHole) {
		scan.holes.pop();
		runTemplate(scan);
	} else scan.depth += charAt(scan, scan.at - 1) === "{" ? 1 : -1;
};

/** Moves past the string literal at the cursor, its body blanked in a bare scan. */
const stringLiteral = (scan: Scan): void => {
	const from = scan.at;
	skipString(scan);
	if (scan.bare) blank(scan, { from: from + 1, to: scan.at - 1 });
};

/** Moves past a `/`: a regex literal when one starts there, else the one character.
    A bare scan writes the whole regex (flags too) as `"` and spaces, one operand, so
    its closing `/` never reads as a division joining the line to the next. */
const onSlash = (scan: Scan): void => {
	const from = scan.at;
	if (!(startsRegex(scan) && skipRegex(scan))) scan.at += 1;
	else if (scan.bare) quoteOut(scan, { from, to: scan.at });
};

/** Writes the span as `"` and spaces: one operand, lines kept. */
const quoteOut = (scan: Scan, span: Span): void => {
	blank(scan, span);
	scan.out[span.from] = '"';
	scan.out[span.to - 1] = '"';
};

/** Moves past a parenthesis at the cursor, noting the `(` of one that closes. */
const onParen = (scan: Scan): void => {
	if (charAt(scan, scan.at) === "(") scan.parens.push(scan.at);
	else scan.parenAt = scan.parens.pop() ?? scan.parenAt;
	scan.at += 1;
};

/** Moves past a template literal's opening backtick and its text. */
const onBacktick = (scan: Scan): void => {
	scan.at += 1;
	runTemplate(scan);
};

/** What to do at each character that can open or close something. */
const ON_CHAR: { readonly [ch: string]: (scan: Scan) => void } = {
	"'": stringLiteral,
	'"': stringLiteral,
	"`": onBacktick,
	"{": onBrace,
	"}": onBrace,
	"(": onParen,
	")": onParen,
	"/": onSlash,
};

/** Moves past the token at the cursor, blanking a comment or template text on the way. */
const step = (scan: Scan): void => {
	if (skipComment(scan)) return;
	const on = ON_CHAR[charAt(scan, scan.at)];
	if (on) on(scan);
	else scan.at += 1;
};

const scanned = (source: { readonly text: string; readonly bare: boolean }) => {
	const { text, bare } = source;
	const scan: Scan = {
		text,
		out: text.split(""),
		holes: [],
		parens: [],
		parenAt: 0,
		bare,
		depth: 0,
		at: 0,
		unsure: false,
	};
	while (scan.at < text.length) step(scan);
	return { text: scan.out.join(""), unsure: scan.unsure };
};

/** `text` with comments and template text blanked, offsets and lines kept. */
export const maskJs = (text: string): string =>
	scanned({ text, bare: false }).text;

/** `text` read both ways: `code` is maskJs; `bare` has string and regex bodies
    blanked too, so only code is left to read; `unsure` when any of it could not be
    read for sure. */
export const lexJs = (
	text: string,
): {
	readonly code: string;
	readonly bare: string;
	readonly unsure: boolean;
} => {
	const bare = scanned({ text, bare: true });
	return { code: maskJs(text), bare: bare.text, unsure: bare.unsure };
};
