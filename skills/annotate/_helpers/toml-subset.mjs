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
	let clean = "";
	let quote = null;
	const depth = [];
	let i = 0;
	while (i < text.length) {
		const c = text[i];
		if (quote) {
			const step = quote.endsWith('"') && c === "\\" ? 2 : 1;
			if (text.startsWith(quote, i)) {
				clean += quote;
				i += quote.length;
				quote = null;
				continue;
			}
			if (quote.length === 1 && c === "\n") return { clean, open: "string" };
			clean += text.slice(i, i + step);
			i += step;
			continue;
		}
		const triple = text.slice(i, i + 3);
		if (triple === '"""' || triple === "'''") quote = triple;
		else if (c === '"' || c === "'") quote = c;
		else if (c === "#") {
			const end = text.indexOf("\n", i);
			i = end < 0 ? text.length : end;
			continue;
		}
		if (quote) {
			clean += quote;
			i += quote.length;
			continue;
		}
		if (OPENERS[c]) depth.push(OPENERS[c]);
		if (c === "]" || c === "}") depth.pop();
		clean += c;
		i += 1;
	}
	const open = quote ? "string" : (depth.at(-1) ?? null);
	return { clean, open };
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
	let at = 0;
	while (at < lines.length) {
		const line = scan(lines[at]).clean.trim();
		const header = line.match(HEADER);
		if (!line || header) {
			if (header) {
				const name = unquoteName(header[1]);
				current = tables.get(name) ?? new Map();
				tables.set(name, current);
			}
			at += 1;
			continue;
		}
		const entry = readEntry(lines, at);
		current.set(entry.key, entry.value);
		at = entry.next;
	}
	return tables;
};

const STRING = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;

/** The string a raw value holds, or undefined when it is not a plain string. */
export const stringValue = (raw) => {
	const m = raw?.match(/^(?:"((?:[^"\\]|\\.)*)"|'([^']*)')$/);
	return m ? (m[1] ?? m[2]) : undefined;
};

/** The strings in a raw array value; [] when the value is not an array. */
export const stringArray = (raw) =>
	raw?.startsWith("[")
		? [...raw.matchAll(STRING)].map((m) => m[1] ?? m[2])
		: [];
