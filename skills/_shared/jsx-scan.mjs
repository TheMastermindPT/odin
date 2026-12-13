// jsx-scan.mjs — the JSX half of the JS/TS scan in test-ranges.mjs: where an element
// starts, and one step inside a tag or between tags. Element text is never code, so an
// apostrophe, a `//` or a call written in it opens nothing and names no test.
//
// The scan is always in one mode: `code`, `template`, `tag` (from `<Name` to its `>`) or
// `text` (from there to the closing tag). An open element is a `<` frame on the scan's
// bracket stack; a `{` in a tag or in text is a frame that returns to that mode when it
// closes, with ordinary code in between. Each frame keeps the mode to go back to.
//
// A `<` opens an element only where an expression can start; after a value it is a
// comparison or type arguments. Where the two readings stay open, JSX is read strictly
// (closing tags must match, a raw `>` or `}` in text is an error, as in TypeScript and
// Babel), so a wrong reading ends as a file that cannot be scanned, never as a range.
//
// A step returns `{ end, mode }`, or null for a source that is not well-formed JSX.
//
// Importable (pure): readsJsx, opensElement, openElement, tagStep, textStep,
// typeArgumentStep.

/** True when the file at `path` may hold JSX: every script but `.ts`, `.mts` and `.cts`,
    where `<T>x` is a type assertion. Plain `.js` counts, since Babel and Vite setups
    write JSX there and JavaScript gives `<` no other meaning where a value can start. */
export const readsJsx = (path) => !/\.[mc]?ts$/i.test(path);

const IDENT = String.raw`[\p{L}_$][\p{L}\p{N}\p{M}_$\-]*`;
const NAME = `${IDENT}(?:[.:]${IDENT})*`;
const sticky = (pattern) => new RegExp(pattern, "uy");

const OPENING = sticky(String.raw`<\s*(?:(${NAME})|(?=>))`);
const CLOSING = sticky(String.raw`<\s*/\s*(${NAME})?\s*>`);
const SELF_CLOSING = sticky(String.raw`/\s*>`);
const TEXT = sticky("[^<>{}]*");
// White space, or an attribute: its name, then maybe a quoted value (no escapes in JSX)
// or the `=` before a braced one.
const IN_TAG = sticky(
	String.raw`\s+|${NAME}(?:\s*=\s*(?:"[^"]*"|'[^']*'|(?=\{)))?`,
);

// What only a type parameter list can be, the rule TypeScript applies in a `.tsx` file:
// `<T,`, `<T =` or `<T extends X`. A bare `<T>(` is a generic signature when an arrow or
// the `}` of its type or class comes before any slash or quote: with no slash no tag has
// closed, so in JSX that `>` or `}` would stand raw in text.
const TYPE_PARAMETERS = sticky(
	String.raw`<\s*(?:const\s+)?${IDENT}\s*(?:[,=]|extends\s+(?![=>/]))`,
);
const GENERIC_SIGNATURE = sticky(
	String.raw`<\s*${IDENT}\s*>\s*\((?:[^{}'"\x60/]|\{[^{}'"\x60/]*\})*(?:\)\s*=>|\})`,
);

/** The match of the sticky `pattern` at `i`, or null. */
const matchAt = (pattern, source, i) => {
	pattern.lastIndex = i;
	return pattern.exec(source);
};

const VALUE_AFTER = new Set([..."(,=:[!&|?{};+-*/%>~^"]);
// A keyword a value follows; after a single `.` it is a property name.
const VALUE_WORD =
	/(?<![\p{L}\p{N}_$#]|(?<!\.\.)\.)(?:return|default|case|do|else|in|of|instanceof|typeof|delete|void|throw|yield|await)$/u;
const SPREAD_OR_INTERPOLATION = /(?:\.\.\.|\$\{)$/;
const CONDITION = /(?<![\p{L}\p{N}_$.#])(?:if|while|for|with)\s*$/u;
// An operator written right after a value: `i++`, `i--`, or TypeScript's `value!`.
const POSTFIX = /(?:\+\+|--|[\p{L}\p{N}_$)\]]!)$/u;

/** The last characters of `source` before `end`: enough for any pattern above. */
const tailAt = (source, end) => source.slice(Math.max(0, end - 24), end);

/** True when a value can start after the code read so far, so a `<` is no operator. */
const expectsValue = (scan, source) => {
	const before = tailAt(source, scan.prevEnd);
	if (SPREAD_OR_INTERPOLATION.test(before)) return true;
	if (scan.prev === ")") return CONDITION.test(tailAt(source, scan.parenAt));
	if (VALUE_AFTER.has(scan.prev)) return !POSTFIX.test(before);
	return scan.prev === "" || VALUE_WORD.test(before);
};

/** True when the `<` at `i` opens a JSX element or fragment. */
export const opensElement = (scan, source, i) =>
	source[i] === "<" &&
	source[i - 1] !== "<" &&
	matchAt(OPENING, source, i) !== null &&
	expectsValue(scan, source) &&
	matchAt(TYPE_PARAMETERS, source, i) === null &&
	matchAt(GENERIC_SIGNATURE, source, i) === null;

/** Open the element at `i`; `mode` is the one to go back to once it is closed. */
export const openElement = (scan, source, i, mode) => {
	const m = matchAt(OPENING, source, i);
	if (m === null) return null;
	scan.stack.push({ ch: "<", at: i, name: m[1], mode });
	const end = i + m[0].length;
	return source[end] === "<"
		? openTypeArguments(scan, end, "tag")
		: { end, mode: "tag" };
};

/** Close the innermost element, whose last tag ends at `end`. */
const endElement = (scan, end) => {
	const { mode } = scan.stack.pop();
	// An element is a value, as an index expression is: a `/` or `<` after it is an operator.
	scan.prev = "]";
	scan.prevEnd = end;
	return { end, mode };
};

/** Open the braces at `i` of an attribute value, a spread or a child expression. */
const openContainer = (scan, i, mode) => {
	scan.stack.push({ ch: "{", at: i, mode });
	scan.prev = "{";
	scan.prevEnd = i + 1;
	return { end: i + 1, mode: "code" };
};

/** One step inside a tag (its comments are the caller's). */
export const tagStep = (scan, source, i) => {
	if (source[i] === ">") return { end: i + 1, mode: "text" };
	if (source[i] === "{") return openContainer(scan, i, "tag");
	const selfClosing = matchAt(SELF_CLOSING, source, i);
	if (selfClosing) return endElement(scan, i + selfClosing[0].length);
	const m = matchAt(IN_TAG, source, i);
	return m && { end: i + m[0].length, mode: "tag" };
};

/** One step between an element's tags: its text, then the tag or braces ending it. */
export const textStep = (scan, source, i) => {
	const at = i + matchAt(TEXT, source, i)[0].length;
	if (source[at] === "{") return openContainer(scan, at, "text");
	if (source[at] !== "<") return null;
	const closing = matchAt(CLOSING, source, at);
	if (closing === null) return openElement(scan, source, at, "text");
	if (closing[1] !== scan.stack.at(-1).name) return null;
	return endElement(scan, at + closing[0].length);
};

// ---- type arguments on a tag: `<Select<Option> …>`, scanned as code ----

const openTypeArguments = (scan, i, mode) => {
	scan.stack.push({ ch: "<T", at: i, mode });
	scan.prev = "<";
	scan.prevEnd = i + 1;
	return { end: i + 1, mode: "code" };
};

/** The step for an angle bracket directly inside a tag's type arguments, or null for
    any other code. The `>` of an arrow closes nothing. */
export const typeArgumentStep = (scan, source, i) => {
	const top = scan.stack.at(-1);
	if (top?.ch !== "<T") return null;
	if (source[i] === "<") return openTypeArguments(scan, i, "code");
	if (source[i] !== ">" || source[i - 1] === "=") return null;
	return { end: i + 1, mode: scan.stack.pop().mode };
};
