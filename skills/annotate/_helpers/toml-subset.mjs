// toml-subset.mjs: the small part of TOML that recon needs from Cargo.toml and
// pyproject.toml: table headers, `key = value` lines, and values that run over several
// lines (arrays, inline tables, triple-quoted strings). Any other line, or a value still
// open at the end of the file, throws: a manifest recon cannot read is broken, never
// empty. Values come back as raw text with comments removed; stringValue and
// stringArray read the two shapes recon uses.
//
// Importable: parseTomlSubset, stringValue, stringArray.

const OPENERS = { "[": "array", "{": "inline table" };

/** Scans `text` from a value start; `{ clean, open }`: the text with comments removed,
    and the construct still open at its end ("array", "inline table", "string") or null. */
const scan = (text) => {
	const s = { text, i: 0, clean: "", quote: null, depth: [], broken: false };
	while (s.i < text.length && !s.broken) {
		if (s.quote) stepInString(s);
		else stepOutside(s);
	}
	const open = s.quote ? "string" : (s.depth.at(-1) ?? null);
	return { clean: s.clean, open };
};

/** Copies `n` characters of the scanned text into the clean text. */
const take = (s, n) => {
	s.clean += s.text.slice(s.i, s.i + n);
	s.i += n;
};

/** One step inside a string: its closing quote, an escape, or one character. A
    one-line string that meets a line end stays open (the value is broken). */
const stepInString = (s) => {
	const c = s.text[s.i];
	if (s.text.startsWith(s.quote, s.i)) {
		take(s, s.quote.length);
		s.quote = null;
	} else if (s.quote.length === 1 && c === "\n") s.broken = true;
	else take(s, s.quote.endsWith('"') && c === "\\" ? 2 : 1);
};

const QUOTE_START = /"""|'''|"|'/y;

/** The string opener (one or three quotes) at `i`, or undefined. */
const quoteAt = (text, i) => {
	QUOTE_START.lastIndex = i;
	return QUOTE_START.exec(text)?.[0];
};

/** One step outside strings: a string start, a comment (dropped), or one character
    that may open or close an array or inline table. */
const stepOutside = (s) => {
	const c = s.text[s.i];
	const quote = quoteAt(s.text, s.i);
	if (quote) {
		s.quote = quote;
		take(s, quote.length);
		return;
	}
	if (c === "#") {
		const end = s.text.indexOf("\n", s.i);
		s.i = end < 0 ? s.text.length : end;
		return;
	}
	if (OPENERS[c]) s.depth.push(OPENERS[c]);
	if (c === "]" || c === "}") s.depth.pop();
	take(s, 1);
};

const HEADER = /^\[\[?\s*([^\]]+?)\s*\]\]?$/;
const KEY_VALUE =
	/^("[^"]*"|'[^']*'|[A-Za-z0-9_-]+(?:\s*\.\s*(?:"[^"]*"|'[^']*'|[A-Za-z0-9_-]+))*)\s*=/;

const unquoteName = (name) =>
	name
		.split(".")
		.map((part) => part.trim().replace(/^["']|["']$/g, ""))
		.join(".");

/** Reads one `key = value` entry starting at `lines[at]`; `{ key, value, next }`. */
const readEntry = (lines, at) => {
	const first = scan(lines[at]).clean.trim();
	const kv = first.match(KEY_VALUE);
	if (!kv) throw new Error(`line ${at + 1} is not a TOML table or key = value`);
	let raw = lines[at];
	let end = at;
	let state = scan(raw.slice(raw.indexOf("=") + 1));
	while (state.open) {
		end += 1;
		if (end >= lines.length)
			throw new Error(`unterminated ${state.open} from line ${at + 1}`);
		raw += `\n${lines[end]}`;
		state = scan(raw.slice(raw.indexOf("=") + 1));
	}
	return { key: unquoteName(kv[1]), value: state.clean.trim(), next: end + 1 };
};

/** The tables of `text`: Map of dotted table name ("" for the top) to Map of key to raw
    value. Throws an Error naming the line on anything outside the subset. */
export const parseTomlSubset = (text) => {
	const lines = text.replace(/\r\n/g, "\n").split("\n");
	const tables = new Map([["", new Map()]]);
	let current = tables.get("");
	const openTable = (name) => {
		current = tables.get(name) ?? new Map();
		tables.set(name, current);
	};
	let at = 0;
	while (at < lines.length) {
		const line = scan(lines[at]).clean.trim();
		const header = line.match(HEADER);
		if (header) openTable(unquoteName(header[1]));
		const entry = line && !header ? readEntry(lines, at) : null;
		if (entry) current.set(entry.key, entry.value);
		at = entry ? entry.next : at + 1;
	}
	return tables;
};

/** The text a double- or single-quoted match captured. */
const captured = (m) => m[1] ?? m[2];

const STRING = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;

/** The string a raw value holds, or undefined when it is not a plain string. */
export const stringValue = (raw) => {
	const m = raw?.match(/^(?:"((?:[^"\\]|\\.)*)"|'([^']*)')$/);
	return m && captured(m);
};

/** The strings in a raw array value; [] when the value is not an array. */
export const stringArray = (raw) =>
	raw?.startsWith("[") ? [...raw.matchAll(STRING)].map(captured) : [];
