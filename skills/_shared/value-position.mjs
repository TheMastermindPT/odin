// value-position.mjs — whether a value can start after the code read so far: the one
// question that tells a regular expression from a division and a JSX tag from a
// comparison. The JS/TS scan in test-ranges.mjs asks it at a `/`, jsx-scan.mjs at a `<`,
// and src/surface-js.ts at a `/`: this is the one owner of the regex-or-division rule.
// surface-js once kept its own copy. Where only that copy said regex (`a++ /`, `a! /`,
// `x.return /`, `this.#in /`, `café /`) the `/` is a division, so nothing of it was kept;
// tests/regex-position.test.ts holds both answers on one table.
//
// It reads the scan's `prev` (the last code character, or VALUE), `prevEnd` (the index
// just past it) and `parenAt` (the `(` of the last closed parentheses).
//
// Importable (pure): VALUE, expectsValue.

/** The scan's `prev` after a regular expression or a JSX element, whose last character
    (`/` or `>`) would read as an operator. */
export const VALUE = "value";

const OPERATORS = new Set([..."(,=:[!&|?{};+-*/%<>~^"]);
// A keyword a value follows; after a single `.` it is a property name.
const KEYWORD =
	/(?<![\p{L}\p{N}_$#]|(?<!\.\.)\.)(?:return|default|case|do|else|in|of|instanceof|typeof|new|delete|void|throw|yield|await)$/u;
const CONDITION = /(?<![\p{L}\p{N}_$.#])(?:if|while|for|with)\s*$/u;
const SPREAD_OR_INTERPOLATION = /(?:\.\.\.|\$\{)$/;
const INCREMENT = /(?:\+\+|--)$/;
const ATTACHED_BANG = /[\p{L}\p{N}_$)\]]!$/u;

/** The last characters of `source` before `end`: enough for any pattern above. */
const tailAt = (source, end) => source.slice(Math.max(0, end - 24), end);

/** The index `end` moved back over the spaces and block comments just before it, so a
    block comment between `if` and its `(` still leaves the code ending at the `if`. */
const codeEnd = (source, end) => {
	let at = end;
	for (;;) {
		while (at > 0 && /\s/.test(source[at - 1])) at -= 1;
		const open = source.endsWith("*/", at)
			? source.lastIndexOf("/*", at - 4)
			: -1;
		if (open < 0) return at;
		at = open;
	}
};

/** True when the code `before` ends with TypeScript's `value!`: a `!` written right after
    a value, not after a keyword (`return!a`) or a condition (`if(a)!b`). */
const isNonNull = (before, afterCondition) => {
	if (!ATTACHED_BANG.test(before)) return false;
	const operand = before.slice(0, -1);
	return operand.endsWith(")") ? !afterCondition : !KEYWORD.test(operand);
};

/** True when a value can start after the code `scan` has read so far. */
export const expectsValue = (scan, source) => {
	if (scan.prev === "") return true;
	if (scan.prev === VALUE) return false;
	const before = tailAt(source, scan.prevEnd);
	if (SPREAD_OR_INTERPOLATION.test(before)) return true;
	const afterCondition = CONDITION.test(
		tailAt(source, codeEnd(source, scan.parenAt)),
	);
	if (scan.prev === ")") return afterCondition;
	if (OPERATORS.has(scan.prev))
		return !INCREMENT.test(before) && !isNonNull(before, afterCondition);
	return KEYWORD.test(before);
};
