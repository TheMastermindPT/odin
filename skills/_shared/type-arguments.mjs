// type-arguments.mjs — the type arguments of a call (`it.each<Row>(…)`), for the callee
// reader in test-ranges.mjs. While the scan reads code it notes each angle bracket and
// each piece of code a type cannot or may not hold, with the bracket pair it sits in. A
// `>` before a call is then matched back to its `<` over the marks of that same pair, so
// strings, comments and an arrow's `>` never count.
//
// `a < b > (c)` is a call in TypeScript only when `b` reads as a type. A mark that no type
// can hold, between the two brackets, makes them comparisons; one that a value is likelier
// to hold, or any such mark deeper inside, leaves the list unsure.
//
// Importable (pure): noteTypeMark, noteValue, typeArgumentsBefore.

import { expectsValue } from "./value-position.mjs";

// An angle bracket (an arrow's `>` is none), or the `;` no list reaches across.
const BRACKET = /[<;]|(?<!=)>/y;
const OPERATOR = /=(?!>)|[*/%^~]|&&|\|\|/y;
// A sign may be `-1`, and TypeScript's parser reads `x!` as a type. `? x` is a choice or a
// conditional type; `?:`, `?,`, `?)` and `?]` mark an optional part.
const UNSURE = /[+\-!]|\?(?!\s*[:,)\]])/y;
// The value of a type assertion (`<T>b`), on the line of its `>`.
const ASSERTED = />[ \t]*(?!extends\b|is\b)[\p{L}\p{N}_$'"`]/uy;
// Words of a value expression, and `typeof` before anything but a name.
const VALUE_WORDS =
	/\b(?:as|satisfies|function|class|async|await|yield|delete|instanceof)\b|\btypeof\s*[^\s\p{L}_$]/u;

const matchesAt = (pattern, source, i) => {
	pattern.lastIndex = i;
	return pattern.test(source);
};

/** True for a `(` or a backtick right after a value (a call or a tagged template) or after
    a `>` that is no arrow's: the call `f<A>(b)`, or the function type `<T>(b: T) => T`. */
const appliesValue = (scan, source, i) => {
	if (source[i] !== "(" && source[i] !== "`") return false;
	const before = source.slice(Math.max(0, scan.prevEnd - 2), scan.prevEnd);
	return /(?<!=)>$/.test(before) || !expectsValue(scan, source);
};

/** What the code character at `i` says about a type list around it: `<` or `>`, `;` (it
    ends every list it sits directly in), `value` (no type holds it), `unsure`, or null. */
const markOf = (scan, source, i) => {
	if (matchesAt(BRACKET, source, i)) return source[i];
	if (matchesAt(OPERATOR, source, i)) return "value";
	if (matchesAt(UNSURE, source, i)) return "unsure";
	return appliesValue(scan, source, i) ? "unsure" : null;
};

const push = (scan, mark, at) =>
	scan.typeMarks.push({ mark, at, pair: scan.stack.at(-1)?.at });

/** Note the code character at `i` in `scan.typeMarks`, before its bracket is pushed. */
export const noteTypeMark = (scan, source, i) => {
	const mark = markOf(scan, source, i);
	if (mark !== null) push(scan, mark, i);
	if (mark === ">" && matchesAt(ASSERTED, source, i)) push(scan, "unsure", i);
};

/** Note a regular expression or a JSX element starting at `i`: no type holds one. */
export const noteValue = (scan, i) => push(scan, "value", i);

/** The index in `marks` of the `<` that the `>` at index `last` closes, or -1 when the two
    cannot be a list. */
const openingMark = (marks, last) => {
	const { pair } = marks[last];
	let depth = 0;
	for (let k = last; k >= 0; k--) {
		const { mark, pair: around } = marks[k];
		if (around !== pair) continue;
		if (mark === ";" || mark === "value") return -1;
		if (mark === ">") depth++;
		if (mark === "<" && --depth === 0) return k;
	}
	return -1;
};

/** True when every `<` in `marks` has its `>` in the same bracket pair: one left open is a
    comparison. */
const anglesMatch = (marks) => {
	const open = new Map();
	for (const { mark, pair } of marks) {
		const step = { "<": 1, ">": -1 }[mark] ?? 0;
		open.set(pair, (open.get(pair) ?? 0) + step);
	}
	return [...open.values()].every((count) => count === 0);
};

/** The type argument list whose `>` is the last character before `end`: where its `<` is
    and whether it is surely one, `{ start, sure }`; null when that `>` is a comparison,
    an arrow or not there. */
export const typeArgumentsBefore = (scan, source, end) => {
	// Most calls have none: the marks are searched only after a `>`.
	if (source[end - 1] !== ">") return null;
	const marks = scan.typeMarks;
	const last = marks.findLastIndex((m) => m.at === end - 1 && m.mark === ">");
	const first = last < 0 ? -1 : openingMark(marks, last);
	if (first < 0) return null;
	const start = marks[first].at;
	const inside = marks.slice(first, last + 1);
	const sure =
		anglesMatch(inside) &&
		!inside.some((m) => m.mark === "unsure" || m.mark === "value") &&
		!VALUE_WORDS.test(source.slice(start, end));
	return { start, sure };
};
