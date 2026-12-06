// surface-bindings.ts: the names one exported `const`, `let` or `var` statement binds,
// for `odin surface` (surface-names.ts jsExports), read from code whose comments,
// strings, template text and regex bodies are already blanked (surface-js.ts bareJs).
//   every declarator    `export const a = 1, b = 2` gives a and b; the statement ends
//                       at a top-level `;`, or at a line break unless an operator or a
//                       comma joins the next line to it. A comma inside brackets or
//                       inside `<...>` (type arguments, generic parameters, a JSX tag)
//                       or in a JSX element's text (`<p>Hello, world</p>`) starts no
//                       declarator; a later `const` declarator needs a `=`.
//   every binding       object and array patterns, with renames, defaults, holes,
//                       rests and nesting: `{ a, b: c, d = 1, ...e }`, `[x, , y]`.
// A binding it cannot read (a computed key, anything not a name or a pattern) marks
// the read `guessed`; it never drops a name silently.

/** The names a statement binds, and whether any binding could not be read. */
export type Bound = { readonly names: string[]; guessed: boolean };

/** An offset in a text. */
export type Spot = { readonly s: string; readonly at: number };

const NAME = /^[A-Za-z_$][\w$]*$/;
const NAME_AT = /[A-Za-z_$][\w$]*/y;
const SPACE = /^\s$/;
const WORD = /^[\w$]$/;
/** A character that ends an operand, so a `<` after it compares. */
const OPERAND_END = /^[\w$)\]"'`]$/;
const chars = (list: string): ReadonlySet<string> => new Set(list.split(""));
const OPEN = chars("([{");
const CLOSE = chars(")]}");
/** What ends a declarator at the top level, besides a line break. */
const STOPS = chars(";,)]}");
/** A line ending in one of these goes on to the next line. */
const JOINS_AFTER = chars("=+-*/%&|^!?:<>,.");
/** A line starting with one of these continues the line before it. */
const JOINS_BEFORE = chars(".?:+-*/%&|^,=<>");
/** After a `=`, a character that makes it no assignment (`==`, `=>`). */
const NOT_ASSIGN_AFTER = chars("=>");
/** Before a `=`, a character that makes it no assignment (`==`, `!=`, `<=`, `>=`). */
const NOT_ASSIGN_BEFORE = chars("=!<>");
/** After a `<`, a character that makes it a shift or a comparison (`<<`, `<=`). */
const NOT_ANGLE_AFTER = chars("<=");

const charAt = (spot: Spot): string => spot.s[spot.at] ?? "";
const after = (spot: Spot): Spot => ({ s: spot.s, at: spot.at + 1 });
const before = (spot: Spot): Spot => ({ s: spot.s, at: spot.at - 1 });

/** The bracket depth change of one character. */
const depthOf = (ch: string): number =>
	OPEN.has(ch) ? 1 : CLOSE.has(ch) ? -1 : 0;

const skipSpace = (spot: Spot): number => {
	let at = spot.at;
	while (SPACE.test(spot.s[at] ?? "")) at += 1;
	return at;
};

/** The offset of the bracket closing the one at the spot, or -1 when none does. */
const closeOf = (spot: Spot): number => {
	let depth = 0;
	for (let at = spot.at; at < spot.s.length; at += 1) {
		depth += depthOf(spot.s[at] ?? "");
		if (depth === 0) return at;
	}
	return -1;
};

/** The offsets of `s`'s characters for which `hit` holds outside any bracket. */
const topLevel = (s: string, hit: (spot: Spot) => boolean): number[] => {
	const found: number[] = [];
	let depth = 0;
	for (let at = 0; at < s.length; at += 1) {
		const step = depthOf(s[at] ?? "");
		depth += step;
		const outside = step === 0 && depth === 0;
		if (outside && hit({ s, at })) found.push(at);
	}
	return found;
};

const isComma = (spot: Spot): boolean => charAt(spot) === ",";
const isColon = (spot: Spot): boolean => charAt(spot) === ":";

/** `s` cut at its top-level commas. */
const topSplit = (s: string): string[] => {
	const cuts = topLevel(s, isComma);
	return [-1, ...cuts].map((cut, i) => s.slice(cut + 1, cuts[i] ?? s.length));
};

/** True when the `=` at the spot assigns: not `==`, `=>`, `<=`, `>=` or `!=`. */
const assigns = (spot: Spot): boolean =>
	charAt(spot) === "=" &&
	!NOT_ASSIGN_AFTER.has(charAt(after(spot))) &&
	!NOT_ASSIGN_BEFORE.has(charAt(before(spot)));

/** One binding target, a default after a top-level `=` left out. */
const readTarget = (target: string, out: Bound): void => {
	const eq = topLevel(target, assigns)[0];
	const lhs = (eq === undefined ? target : target.slice(0, eq)).trim();
	if (NAME.test(lhs)) out.names.push(lhs);
	else if (lhs.startsWith("{") && lhs.endsWith("}"))
		readObject(lhs.slice(1, -1), out);
	else if (lhs.startsWith("[") && lhs.endsWith("]"))
		readArray(lhs.slice(1, -1), out);
	else out.guessed = true;
};

/** One `{ ... }` pattern item: a rest, a computed key (unreadable), `key: target`, or
    a shorthand name. */
const readProperty = (part: string, out: Bound): void => {
	if (part.startsWith("...")) readTarget(part.slice(3), out);
	else if (part.startsWith("[")) out.guessed = true;
	else {
		const colon = topLevel(part, isColon)[0];
		readTarget(colon === undefined ? part : part.slice(colon + 1), out);
	}
};

function readObject(body: string, out: Bound): void {
	for (const part of topSplit(body).map((p) => p.trim()))
		if (part !== "") readProperty(part, out);
}

function readArray(body: string, out: Bound): void {
	for (const part of topSplit(body).map((p) => p.trim()))
		if (part !== "")
			readTarget(part.startsWith("...") ? part.slice(3) : part, out);
}

/** True when the line break at the spot ends the statement: no operator or comma
    joins the lines around it. */
const endsLine = (spot: Spot): boolean => {
	let back = spot.at - 1;
	while (back >= 0 && SPACE.test(spot.s[back] ?? "")) back -= 1;
	const next = spot.s[skipSpace(spot)] ?? "";
	return !JOINS_AFTER.has(spot.s[back] ?? "") && !JOINS_BEFORE.has(next);
};

/** One open `<...>`: type arguments (`Map<`, right after a name), an opening JSX tag
    or generic parameters (`<p>`, `<T,>`: after no operand), or a closing JSX tag
    (`</p>`). */
type Angle = "type" | "open" | "close";

/** An open `<...>`, and whether a top-level comma was passed inside it. */
type OpenAngle = { readonly kind: Angle; comma: boolean };

/** Where a declarator's walk stands: its bracket depth, its open `<...>`s, innermost
    last, how many JSX elements it is inside (their text is no code), and whether a
    top-level `=` gave it a value. */
type Walk = {
	depth: number;
	readonly angles: OpenAngle[];
	jsx: number;
	assigned: boolean;
};

/** True when the walk is at the top level and the spot ends the declarator: a comma
    only outside every `<...>`, anything else in STOPS, or a line break that ends the
    statement; never inside a JSX element's text. */
const stopsAt = (spot: Spot, walk: Walk): boolean => {
	if (walk.depth !== 0 || walk.jsx > 0) return false;
	const ch = charAt(spot);
	if (ch === ",") return walk.angles.length === 0;
	return STOPS.has(ch) || (ch === "\n" && endsLine(spot));
};

/** True when the `<` at the spot opens type arguments (`Map<`, right after a name),
    generic parameters or a JSX tag (`= <T,>`, `=> <p>`: after no operand); false for
    a comparison (`a < b`) or a shift (`<<`, `<=`). */
const opensAngle = (spot: Spot): boolean => {
	const prev = charAt(before(spot));
	const shift = prev === "<" || NOT_ANGLE_AFTER.has(charAt(after(spot)));
	if (shift) return false;
	if (WORD.test(prev)) return true;
	let back = spot.at - 1;
	while (back >= 0 && SPACE.test(spot.s[back] ?? "")) back -= 1;
	return !OPERAND_END.test(spot.s[back] ?? "");
};

/** The kind of the `<` at the spot, which opens an angle: inside JSX text every `<`
    is a tag. */
const angleAt = (spot: Spot, walk: Walk): Angle => {
	if (charAt(after(spot)) === "/") return "close";
	return walk.jsx === 0 && WORD.test(charAt(before(spot))) ? "type" : "open";
};

/** Closes the innermost `<...>` at the `>` at the spot: an opening JSX tag (not
    self-closing `/>`, nor generic parameters followed by `(`) starts an element's
    text, a closing tag ends one. */
const closeAngle = (spot: Spot, walk: Walk): void => {
	const angle = walk.angles.pop()?.kind;
	if (angle === "close") walk.jsx = Math.max(0, walk.jsx - 1);
	if (angle !== "open" || charAt(before(spot)) === "/") return;
	if (spot.s[skipSpace(after(spot))] !== "(") walk.jsx += 1;
};

/** Follows a top-level character: the open `<...>`s and JSX elements, and a `=`
    that assigns outside every `<...>`. */
const trackTop = (spot: Spot, walk: Walk): void => {
	const ch = charAt(spot);
	if (ch === "<") openAngle(spot, walk);
	else if (ch === ">") closeAngle(spot, walk);
	else if (ch === ",") for (const angle of walk.angles) angle.comma = true;
	else if (walk.angles.length === 0 && assigns(spot)) walk.assigned = true;
};

/** Opens a `<...>` at the `<` at the spot, unless it compares or shifts; inside JSX
    text every `<` opens a tag. */
const openAngle = (spot: Spot, walk: Walk): void => {
	if (walk.jsx > 0 || opensAngle(spot))
		walk.angles.push({ kind: angleAt(spot, walk), comma: false });
};

/** Takes one character into the walk; returns how many it used (2 for an arrow). */
const track = (spot: Spot, walk: Walk): number => {
	const ch = charAt(spot);
	if (ch === "=" && charAt(after(spot)) === ">") return 2;
	const step = depthOf(ch);
	walk.depth += step;
	if (step === 0 && walk.depth === 0) trackTop(spot, walk);
	return 1;
};

/** Where a declarator's type and initializer stop (the offset of the top-level `,`
    that starts the next declarator, or of whatever ends the statement), and the walk
    there. */
const declaratorEnd = (
	from: Spot,
): { readonly at: number; readonly walk: Walk } => {
	const walk: Walk = { depth: 0, angles: [], jsx: 0, assigned: false };
	let at = from.at;
	while (at < from.s.length) {
		const spot = { s: from.s, at };
		if (stopsAt(spot, walk)) return { at, walk };
		at += track(spot, walk);
	}
	return { at: from.s.length, walk };
};

/** The binding at the spot (a name or a whole pattern) and the offset past it, or
    null. */
const bindingAt = (
	spot: Spot,
): { readonly text: string; readonly end: number } | null => {
	const ch = charAt(spot);
	if (ch === "{" || ch === "[") {
		const close = closeOf(spot);
		return close < 0
			? null
			: { text: spot.s.slice(spot.at, close + 1), end: close + 1 };
	}
	NAME_AT.lastIndex = spot.at;
	const name = NAME_AT.exec(spot.s)?.[0];
	return name === undefined ? null : { text: name, end: spot.at + name.length };
};

/** True when the walk ended inside a JSX element, or inside a `<...>` a comma was
    passed in (a comparison may have hidden a declarator: `a<b, y = 2`); a lone open
    `<` with no comma (`n<3`) is a comparison and reads clean. */
const leftOpen = (walk: Walk): boolean =>
	walk.jsx > 0 || walk.angles.some((angle) => angle.comma);

/** The names the declarators from the spot (just past `const`, `let` or `var`)
    bind. With `needsValue` (a `const` that is not `declare`), a declarator after the
    first that is given no value is no declarator: the read is guessed, the name
    dropped. A declarator that ends left open (leftOpen) is guessed too. */
export const declaredNames = (start: Spot, needsValue: boolean): Bound => {
	const out: Bound = { names: [], guessed: false };
	const { s } = start;
	let at = start.at;
	/** True from the second declarator on, when it needs a value. */
	let mustAssign = false;
	for (;;) {
		const binding = bindingAt({ s, at: skipSpace({ s, at }) });
		if (binding === null) return guessed(out);
		const end = declaratorEnd({ s, at: binding.end });
		if (leftOpen(end.walk)) out.guessed = true;
		if (mustAssign && !end.walk.assigned) return guessed(out);
		readTarget(binding.text, out);
		at = end.at;
		if (s[at] !== ",") return out;
		at += 1;
		mustAssign = needsValue;
	}
};

const guessed = (out: Bound): Bound => {
	out.guessed = true;
	return out;
};
