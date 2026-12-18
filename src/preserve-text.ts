// preserve-text.ts: what `odin preserve` (preserve.ts) will not copy by its content. A
// file is read the way a person would see it: UTF-8, or UTF-16 told by its byte-order
// mark or by NUL bytes on one side of each pair; ANSI colour codes are taken out; JSON
// string escapes (`\n`, `\u0041`) are decoded, up to three layers deep, and ANSI codes
// are taken out of each decoded layer too. Each line of each view is checked against
// the token rules of secret-rules.mjs (tokenRuleIds: not personal-path or private-term,
// which nearly every log hits).
//
// A file that is none of those encodings, or that decodes to text holding NUL, is
// binary or undecodable: it is never copied blind (contentSkip says why).
//
// Not recognised (NOT_RECOGNISED, said in every preserve result): a token wrapped
// across lines, a URL-encoded, base64 or HTML-entity token, and a secret without a
// token shape in a file renamed from an env file.
//
// Importable: contentSkip, NOT_RECOGNISED.

import { tokenRuleIds } from "../skills/_shared/secret-rules.mjs";

const UTF8 = new TextDecoder("utf-8", { fatal: true });
const UTF16LE = new TextDecoder("utf-16le", { fatal: true });
const UTF16BE = new TextDecoder("utf-16be", { fatal: true });

/** The UTF-16 decoder whose NULs fall on one side of every byte pair, or null. */
const byNulSide = (bytes: Uint8Array): TextDecoder | null => {
	if (bytes.length % 2 !== 0) return null;
	let odd = 0;
	let even = 0;
	bytes.forEach((byte, at) => {
		if (byte === 0) at % 2 === 0 ? even++ : odd++;
	});
	if (even === 0) return UTF16LE;
	if (odd === 0) return UTF16BE;
	return null;
};

const decoderOf = (bytes: Uint8Array): TextDecoder | null => {
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return UTF16LE;
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return UTF16BE;
	return bytes.includes(0) ? byNulSide(bytes) : UTF8;
};

/** The text of `bytes`, or null when it is binary or undecodable. */
const decodeText = (bytes: Uint8Array): string | null => {
	const decoder = decoderOf(bytes);
	if (decoder === null) return null;
	try {
		const text = decoder.decode(bytes);
		return text.includes("\0") ? null : text;
	} catch {
		return null;
	}
};

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
// CSI sequences (colours, cursor moves), OSC sequences (titles, links), and the
// two-byte escapes.
const ANSI = new RegExp(
	`${ESC}\\[[0-?]*[ -/]*[@-~]|${ESC}\\][^${BEL}${ESC}]*(?:${BEL}|${ESC}\\\\)|${ESC}[@-Z\\\\-_]`,
	"g",
);
const JSON_ESCAPE = /\\(u[0-9a-fA-F]{4}|["\\/bfnrt])/g;
const SIMPLE_ESCAPES: Readonly<Record<string, string>> = {
	'"': '"',
	"\\": "\\",
	"/": "/",
	b: "\b",
	f: "\f",
	n: "\n",
	r: "\r",
	t: "\t",
};
const JSON_LAYERS = 3;

const unescapeJson = (text: string): string =>
	text.replace(JSON_ESCAPE, (_, code: string) =>
		code.startsWith("u")
			? String.fromCharCode(Number.parseInt(code.slice(1), 16))
			: (SIMPLE_ESCAPES[code] ?? code),
	);

/** The text with ANSI codes out, then each JSON-unescaped layer that changes it, with
    ANSI codes taken out again (an escaped `\u001b[32m` shows up only once decoded). */
const viewsOf = (text: string): string[] => {
	const views = [text.replace(ANSI, "")];
	let last = text;
	for (let layer = 0; layer < JSON_LAYERS; layer++) {
		const next = unescapeJson(last);
		if (next === last) break;
		views.push(next.replace(ANSI, ""));
		last = next;
	}
	return views;
};

/** What the scan does not recognise, said in every `odin preserve` result. */
export const NOT_RECOGNISED =
	"tokens wrapped across lines, URL-encoded, base64 or HTML-entity tokens, and secrets in files renamed from .env";

/** The first token rule any line of any view of `text` hits, or null. */
const tokenRuleOf = (text: string): string | null => {
	for (const view of viewsOf(text))
		for (const line of view.split(/\r\n|\r|\n/)) {
			const [rule] = tokenRuleIds(line);
			if (rule !== undefined) return rule;
		}
	return null;
};

/** Why a file of `bytes` is not copied (`binary or undecodable`, `secret: <rule>`), or
    null when its content may be copied. */
export const contentSkip = (bytes: Uint8Array): string | null => {
	const text = decodeText(bytes);
	if (text === null) return "binary or undecodable";
	const rule = tokenRuleOf(text);
	return rule === null ? null : `secret: ${rule}`;
};
