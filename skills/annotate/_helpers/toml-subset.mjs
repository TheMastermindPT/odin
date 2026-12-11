// toml-subset.mjs: a strict reader for the part of TOML that Cargo.toml and
// pyproject.toml use: table and array-of-tables headers, dotted keys, basic and literal
// strings (one-line and multi-line), arrays, inline tables, and bare scalars (numbers,
// booleans, dates). It builds nested plain objects; a bare scalar is a Bare value. Any
// text outside that grammar throws an Error naming its line: a manifest recon cannot
// read is broken, never empty. It does not reject duplicate keys.
//
// Importable: parseTomlSubset, isTable.

class Bare {
	constructor(text) {
		this.text = text;
	}
}

/** True for a TOML table (a plain object), false for arrays, strings and Bare. */
export const isTable = (value) =>
	value !== null && typeof value === "object" && value.constructor === Object;

const lineOf = (p, at = p.i) => p.text.slice(0, at).split("\n").length;
const fail = (p, message, at) => {
	throw new Error(`line ${lineOf(p, at)}: ${message}`);
};
const failOpen = (what, p, start) => {
	throw new Error(`unterminated ${what} from line ${lineOf(p, start)}`);
};

const peek = (p, text) => p.text.startsWith(text, p.i);
const atEnd = (p) => p.i >= p.text.length;

/** Matches the sticky regex `re` at the cursor; the match text (consumed) or null. */
const eat = (p, re) => {
	re.lastIndex = p.i;
	const m = re.exec(p.text);
	if (!m) return null;
	p.i += m[0].length;
	return m[0];
};

const SPACES = /[ \t]*/y;
const COMMENT = /#[^\n]*/y;
const BLANK = /(?:[ \t\n]|#[^\n]*)*/y;
const BARE_KEY = /[A-Za-z0-9_-]+/y;
// true, false, inf, nan, or a number or date (a date may carry a time after a space).
const BARE_SCALAR =
	/(?:true|false|[+-]?(?:inf|nan)|[+-]?[0-9][0-9A-Za-z_+\-.:]*(?: [0-9]{2}:[0-9]{2}(?::[0-9]{2}(?:\.[0-9]+)?)?(?:Z|[+-][0-9]{2}:[0-9]{2})?)?)(?![A-Za-z0-9_])/y;

/** Ends a line: spaces, an optional comment, then a newline or the end. */
const endLine = (p, after) => {
	eat(p, SPACES);
	eat(p, COMMENT);
	if (atEnd(p)) return;
	if (peek(p, "\n")) p.i += 1;
	else fail(p, `unexpected text after the ${after}`);
};

// --- strings ----------------------------------------------------------------

const ESCAPES = { b: "\b", t: "\t", n: "\n", f: "\f", r: "\r", e: "\x1b" };

const readEscape = (p) => {
	const c = p.text[p.i + 1];
	const hex = { u: 4, U: 8 }[c];
	if (hex) {
		const code = p.text.slice(p.i + 2, p.i + 2 + hex);
		p.i += 2 + hex;
		return String.fromCodePoint(Number.parseInt(code, 16));
	}
	p.i += 2;
	return ESCAPES[c] ?? c;
};

/** A string between `quote` delimiters; escapes only in basic (") strings. */
const readString = (p, quote) => {
	const start = p.i;
	const multi = quote.length === 3;
	const basic = quote.startsWith('"');
	p.i += quote.length;
	if (multi && peek(p, "\n")) p.i += 1;
	let out = "";
	while (!peek(p, quote)) {
		checkStringGoesOn(p, multi, start);
		out += readStringChar(p, basic);
	}
	p.i += quote.length;
	return out;
};

/** Throws when a string meets the end of the file, or a one-line string a line end. */
const checkStringGoesOn = (p, multi, start) => {
	if (multi && atEnd(p)) failOpen("string", p, start);
	const lineEnd = atEnd(p) || peek(p, "\n");
	if (!multi && lineEnd) fail(p, "unterminated string");
};

/** One character of a string, an escape sequence read as one in a basic string. */
const readStringChar = (p, basic) => {
	if (basic && peek(p, "\\")) return readEscape(p);
	p.i += 1;
	return p.text[p.i - 1];
};

const QUOTES = ['"""', "'''", '"', "'"];
const quoteAt = (p) => QUOTES.find((q) => peek(p, q));

// --- keys -------------------------------------------------------------------

const readSimpleKey = (p) => {
	const quote = quoteAt(p);
	if (quote?.length === 1) return readString(p, quote);
	return eat(p, BARE_KEY) ?? fail(p, "expected a key");
};

/** A dotted key as its parts. */
const readKey = (p) => {
	const parts = [readSimpleKey(p)];
	eat(p, SPACES);
	while (peek(p, ".")) {
		p.i += 1;
		eat(p, SPACES);
		parts.push(readSimpleKey(p));
		eat(p, SPACES);
	}
	return parts;
};

/** The table at `parts` under `table`, made when missing; the last element of an
    array of tables. */
const descend = (p, table, parts) => {
	let at = table;
	for (const part of parts) {
		at[part] ??= {};
		at = Array.isArray(at[part]) ? at[part].at(-1) : at[part];
		if (!isTable(at)) fail(p, `${parts.join(".")} is not a table`);
	}
	return at;
};

/** `key = value` into `table`. */
const readPair = (p, table) => {
	const key = readKey(p);
	if (!peek(p, "=")) fail(p, "expected = after the key");
	p.i += 1;
	eat(p, SPACES);
	descend(p, table, key.slice(0, -1))[key.at(-1)] = readValue(p);
};

// --- values -----------------------------------------------------------------

/** The items of an array, or the pairs of an inline table, up to `close`. */
const readItems = (p, close, what, readOne) => {
	const start = p.i;
	p.i += 1;
	for (;;) {
		eat(p, BLANK);
		if (atEnd(p)) failOpen(what, p, start);
		if (peek(p, close)) break;
		readOne();
		eat(p, BLANK);
		if (atEnd(p)) failOpen(what, p, start);
		if (peek(p, close)) break;
		if (!peek(p, ",")) fail(p, `expected , or ${close} in the ${what}`);
		p.i += 1;
	}
	p.i += 1;
};

const readArray = (p) => {
	const items = [];
	readItems(p, "]", "array", () => items.push(readValue(p)));
	return items;
};

const readInlineTable = (p) => {
	const table = {};
	readItems(p, "}", "inline table", () => readPair(p, table));
	return table;
};

const readValue = (p) => {
	const quote = quoteAt(p);
	if (quote) return readString(p, quote);
	if (peek(p, "[")) return readArray(p);
	if (peek(p, "{")) return readInlineTable(p);
	const scalar = eat(p, BARE_SCALAR);
	if (scalar) return new Bare(scalar);
	return atEnd(p) || /[\n#]/.test(p.text[p.i])
		? fail(p, "missing value")
		: fail(p, "expected a value");
};

// --- headers and document ---------------------------------------------------

/** `[a.b]` or `[[a.b]]`; returns the table the following pairs go into. */
const readHeader = (p, root) => {
	const isArray = peek(p, "[[");
	const close = isArray ? "]]" : "]";
	p.i += close.length;
	eat(p, SPACES);
	const key = readKey(p);
	if (!peek(p, close)) fail(p, `expected ${close} to close the table header`);
	p.i += close.length;
	endLine(p, "table header");
	if (!isArray) return descend(p, root, key);
	const parent = descend(p, root, key.slice(0, -1));
	const last = key.at(-1);
	parent[last] ??= [];
	if (!Array.isArray(parent[last]))
		fail(p, `${key.join(".")} is not an array of tables`);
	const table = {};
	parent[last].push(table);
	return table;
};

/** The document as nested plain objects. Throws an Error naming the line on anything
    outside the subset. */
export const parseTomlSubset = (text) => {
	const p = { text: text.replace(/\r\n/g, "\n"), i: 0 };
	const root = {};
	let current = root;
	for (;;) {
		eat(p, BLANK);
		if (atEnd(p)) return root;
		if (peek(p, "[")) current = readHeader(p, root);
		else {
			readPair(p, current);
			endLine(p, "value");
		}
	}
};
