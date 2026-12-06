// frontmatter.mjs — the single owner of artifact frontmatter parsing for _shared.
// splitFrontmatter was a de-facto shared parser exported from regen-decisions-index.mjs
// but absent from that module's stated Importable contract (L0-02/IX-3) — two consumers
// (validate-artifact.mjs, store.mjs) imported it anyway, and a maintainer trusting the
// regen header would have broken both. It now lives in a module whose name and contract
// advertise it; regen imports parseFrontmatter back for its own decision-file reads.
// Importable-only: no CLI, no isMain.
//
// Importable: parseFrontmatter, parseFrontmatterStrict, splitFrontmatter.

/** `v` without one pair of wrapping double or single quotes (a lone quote reads as ""). */
const unquote = (v) => (/^(["'])(?:.*\1)?$/s.test(v) ? v.slice(1, -1) : v);

/** One frontmatter line: `key: value`. */
const FIELD_LINE = /^([A-Za-z0-9_-]+):\s*(.*)$/;

/** `[key, value]` of one frontmatter line (CRLF read as LF), or null when it is no
    field; the value trimmed, its wrapping quotes kept for the caller. */
const fieldOf = (line) => {
	const m = line.replace(/\r$/, "").match(FIELD_LINE);
	return m ? [m[1], m[2].trim()] : null;
};

/** The lines between the opening `---` and the first `\n---`, and where that close
    starts, or null when `text` has no closed frontmatter. */
const blockOf = (text) => {
	if (!text.startsWith("---")) return null;
	const end = text.indexOf("\n---", 3);
	if (end === -1) return null;
	return { lines: text.slice(3, end).split("\n"), end };
};

/** Minimal single-line-value frontmatter parser (deterministic; no multi-line values). */
export function parseFrontmatter(text) {
	const block = blockOf(text);
	if (block === null) return {};
	const fm = {};
	// CRLF reads as LF: a Windows checkout (core.autocrlf) has the same fields.
	for (const line of block.lines) {
		const field = fieldOf(line);
		if (field) fm[field[0]] = unquote(field[1]);
	}
	return fm;
}

const fail = (problem) => {
	throw new Error(problem);
};

/** What is wrong with a value that starts with a quote but does not end with it: the
    quote never closes (a lone quote included), or text follows the closing quote.
    null for any other value. */
const quoteProblem = (value) => {
	const quote = value[0];
	if (quote !== '"' && quote !== "'") return null;
	if (value.length > 1 && value.endsWith(quote)) return null;
	return value.indexOf(quote, 1) === -1
		? "has an unclosed quote"
		: "has text after its closing quote: quote the whole value or none of it";
};

const NO_OPEN = "no frontmatter: the file must start with a --- line";
const NO_CLOSE = "frontmatter is not closed by a --- line";

/** The fields of the strict block's `lines` (the first is the opening line's rest),
    in an object with no prototype, so `__proto__:` is an ordinary field its caller
    can refuse. A problem names the file line number: the opening `---` is line 1. */
const strictFields = (lines) => {
	if (lines[0].replace(/\r$/, "") !== "") fail(NO_OPEN);
	const fm = Object.create(null);
	lines.forEach((line, i) => {
		if (i === 0 || line.trim() === "") return;
		const field = fieldOf(line);
		if (field === null)
			fail(`frontmatter line ${i + 1} is not a "key: value" field`);
		const [key, value] = field;
		if (Object.hasOwn(fm, key)) fail(`frontmatter field ${key} appears twice`);
		const problem = quoteProblem(value);
		if (problem !== null) fail(`frontmatter field ${key} ${problem}`);
		fm[key] = unquote(value);
	});
	return fm;
};

/** `{ fm, body }` of `text`, read strictly on parseFrontmatter's line pattern and quote
    handling: a leading byte order mark stripped, the first line exactly `---`, a whole
    closing `---` line, every non-blank line a field, no key twice, no value that starts
    with a quote but does not end with it.
    Throws an Error naming the first problem. */
export function parseFrontmatterStrict(text) {
	const plain = text.startsWith("﻿") ? text.slice(1) : text;
	const block = blockOf(plain);
	if (block === null) fail(plain.startsWith("---") ? NO_CLOSE : NO_OPEN);
	const close = /^\r?(?:\n|$)/.exec(plain.slice(block.end + 4));
	if (close === null) fail(NO_CLOSE);
	const fm = strictFields(block.lines);
	return { fm, body: plain.slice(block.end + 4 + close[0].length) };
}

/** Split an artifact into { fm, body }: parsed frontmatter map + the text after the closing `---`. */
export function splitFrontmatter(text) {
	const block = blockOf(text);
	if (block === null) return { fm: {}, body: text };
	const afterClose = text.indexOf("\n", block.end + 4);
	const body = afterClose === -1 ? "" : text.slice(afterClose + 1);
	return { fm: parseFrontmatter(text), body };
}
