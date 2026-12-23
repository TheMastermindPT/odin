// title-pattern.mjs — the one reader of the parts of a JS/TS test title that a run fills
// in, shared by the report matcher (reprove-junit.mjs) and the rerun commands
// (earlier-proofs.mjs), so a title both can name is one test to both:
//
//   - a vitest/jest `it.each` placeholder: printf-style (`%s`, `%d`, `%#`, …) or a
//     `$name.path` of an object row; `%%` is a literal percent (S19, D39);
//   - a `${…}` of a template literal, such as a title made in a loop (odin#101), up to its
//     own closing brace; its value may be empty (`a file${n > 1 ? "s" : ""}`). One that
//     never closes is literal text.
//
// Importable (pure): titlePattern.

import { escapeRegExp } from "./test-titles.mjs";

const EACH_PART = /%%|%[sdifjoOp#]|\$[A-Za-z_][\w.]*/y;

/** The index just past the brace that closes the `${` at `at`, or -1. */
const interpolationEnd = (title, at) => {
	let depth = 0;
	for (let i = at + 1; i < title.length; i++) {
		if (title[i] === "{") depth++;
		else if (title[i] === "}" && --depth === 0) return i + 1;
	}
	return -1;
};

/** The part of `title` at `at` a run fills in: `{ end, repeat }`, its pattern being the
    value's character so repeated; `{ end, text }` for `%%`; null for plain text. */
const partAt = (title, at, hasEach) => {
	if (title.startsWith("${", at)) {
		const end = interpolationEnd(title, at);
		return end === -1 ? null : { end, repeat: "*" };
	}
	if (!hasEach) return null;
	EACH_PART.lastIndex = at;
	const [part] = EACH_PART.exec(title) ?? [];
	if (part === undefined) return null;
	const end = at + part.length;
	return part === "%%" ? { end, text: "%" } : { end, repeat: "+" };
};

/** The regular expression source that matches `title` as a run reports it: each part a run
    fills in stands for text of `char` (a pattern of one character), the rest is literal.
    `each: false` for a runner with no `it.each`, where `%s` is plain text. */
export const titlePattern = (title, { char = ".", each = true } = {}) => {
	let pattern = "";
	for (let at = 0; at < title.length; ) {
		const part = partAt(title, at, each);
		if (part === null) {
			pattern += escapeRegExp(title[at]);
			at++;
			continue;
		}
		const text =
			part.text === undefined
				? `${char}${part.repeat}`
				: escapeRegExp(part.text);
		// Two `${…}` side by side are one value: as two, a name that does not match is slow.
		if (text !== `${char}*` || !pattern.endsWith(text)) pattern += text;
		at = part.end;
	}
	return pattern;
};
