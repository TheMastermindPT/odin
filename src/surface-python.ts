// surface-python.ts: the light Python parsers `odin surface` (surface.ts) reads a
// module's public names with, from its text only: the module is never run or imported.
//   pyExports    a Python module's `__all__` when it is a literal list or tuple of
//                strings, never mutated; with no `__all__` and no top-level star
//                import, every top-level `def`/`async def`/`class` and simple
//                assignment name with no `_` prefix, and in a package's
//                `__init__.py` the names its top-level relative imports bind.
//                Anything else (a dynamic or mutated `__all__`, a star import without
//                a literal one, a `def` or `class` under a module-level `try:` or `if`,
//                syntax it cannot read) gives those top-level names marked `guessed`.
//   pyReexports  the modules a Python module imports from (`from .x import`, `from .
//                import x` as `.x`, `from pkg.x import`), each imported name also as
//                a child module (`from .sub import api` gives `.sub` and `.sub.api`),
//                for following a package's re-exports.
// The names are sorted with no repeats; the re-export sources are kept in order.

import { firstGroup, matchesOf, sorted } from "./surface-names.ts";

const PY_ALL = /^__all__\b/m;
const PY_LITERAL = /^[[(]([^\])]*)[\])]/;
const PY_STRING = /^(["'])([A-Za-z_]\w*)\1$/;
const PY_TOP = /^(?:async[ \t]+)?(?:def|class)[ \t]+([A-Za-z]\w*)/gm;
const PY_FROM =
	/^[ \t]*from[ \t]+(\.+[\w.]*|[A-Za-z_][\w.]*)[ \t]+import[ \t]*(\([^)]*\)|[^\n#]+)/gm;

/** The inside of the one `__all__` assignment's list or tuple, `#` comments left
    out, or null when there is none, it is not a bracketed literal alone on its line,
    or `__all__` is assigned again or mutated later. */
const allBody = (text: string): string | null => {
	const start = text.search(PY_ALL);
	if (start < 0) return null;
	const rest = text
		.slice(start)
		.replace(/^__all__[^=]*=[ \t]*/, "")
		.replace(/#[^\n]*/g, "");
	const literal = PY_LITERAL.exec(rest);
	if (literal === null) return null;
	const after = rest.slice(literal[0].length).split("\n")[0]?.trim() ?? "";
	const alone = after === "" || after.startsWith("#");
	const again = PY_ALL_AGAIN.test(text.slice(start + 7));
	return alone && !again ? (literal[1] ?? "") : null;
};

/** `__all__` assigned again or mutated, at any indent: `=`, `+=`, an item assignment,
    or a list method that changes it (`.append`, `.extend`, ...). */
const PY_ALL_AGAIN =
	/^[ \t]*__all__[ \t]*(?:\+?=|\[|\.[ \t]*(?:append|extend|insert|remove|pop|clear)\b)/m;

/** The names of a literal `__all__` list or tuple, or null when it is not one. */
const literalAll = (text: string): string[] | null => {
	const body = allBody(text);
	if (body === null) return null;
	const names = body
		.split(",")
		.map((item) => item.trim())
		.filter((item) => item !== "")
		.map((item) => PY_STRING.exec(item)?.[2]);
	return names.every((name) => name !== undefined) ? (names as string[]) : null;
};

/** A top-level simple assignment, `NAME = ...` or `NAME: T = ...`, with no `_`
    prefix. */
const PY_ASSIGN = /^([A-Za-z]\w*)[ \t]*(?::[^=\n]*)?=(?!=)/gm;
/** Words a PY_ASSIGN match may start with that bind no name (`try: x = 1`). */
const PY_KEYWORDS: ReadonlySet<string> = new Set([
	"if",
	"elif",
	"else",
	"try",
	"except",
	"finally",
	"with",
	"while",
	"for",
	"match",
	"case",
	"lambda",
]);
/** Top-level syntax that binds names the reader does not read, each making the read
    guessed when there is no literal `__all__`: a star import, a tuple, bracketed or
    chained assignment, and a write through `globals()`, `vars()` or `exec`. */
const PY_UNREAD: readonly RegExp[] = [
	/^from[ \t]+\S+[ \t]+import[ \t]*\*/m,
	/^\*?[A-Za-z_]\w*(?:[ \t]*,[ \t]*\*?[A-Za-z_]\w*)+[ \t]*,?[ \t]*=(?!=)/m,
	/^[([][^\n=]*[)\]][ \t]*=(?!=)/m,
	/^[A-Za-z_]\w*[ \t]*=(?!=)[ \t]*[A-Za-z_]\w*[ \t]*=(?!=)/m,
	/^(?:globals\(\)|vars\(\)|exec\()/m,
];
const PY_TRIPLE = /("""|''')[\s\S]*?\1/g;

/** Module-level compound statements whose body binds module names (`try:`, `if`). */
const PY_BLOCKS: ReadonlySet<string> = new Set([
	"if",
	"elif",
	"else",
	"try",
	"except",
	"finally",
	"with",
	"for",
	"while",
	"match",
]);
const PY_INDENTED_DEF = /^[ \t]+(?:async[ \t]+)?(?:def|class)\b/;

/** True when a `def` or `class` is indented under a module-level block such as
    `try:` or `if`: it binds a module name the top-level reader does not read. */
const defUnderBlock = (code: string): boolean => {
	let block = "";
	for (const line of code.split("\n")) {
		if (/^[ \t]*(?:#|$)/.test(line)) continue;
		if (!/^[ \t]/.test(line)) block = /^\w+/.exec(line)?.[0] ?? "";
		else if (PY_BLOCKS.has(block) && PY_INDENTED_DEF.test(line)) return true;
	}
	return false;
};

/** `text` with each triple-quoted string blanked (lines kept), and whether one never
    closes. */
const withoutTriples = (
	text: string,
): { readonly code: string; readonly unsure: boolean } => {
	const code = text.replace(PY_TRIPLE, (s) => s.replace(/[^\n]/g, " "));
	return { code, unsure: /"""|'''/.test(code) };
};

/** The top-level `def`, `async def`, `class` and simple assignment names with no
    `_` prefix. */
const topNames = (code: string): string[] => [
	...matchesOf(PY_TOP, code).map(firstGroup),
	...matchesOf(PY_ASSIGN, code)
		.map(firstGroup)
		.filter((name) => !PY_KEYWORDS.has(name)),
];

/** A top-level relative import, `from .x import ...` (one line or a parenthesised
    list over several). */
const PY_FROM_RELATIVE =
	/^from[ \t]+\.+[\w.]*[ \t]+import[ \t]*(\([^)]*\)|[^\n#]+)/gm;

/** The names a barrel's top-level relative imports bind (`from .x import a, b as c`
    binds a and c), with no `_` prefix. */
const relativeBound = (code: string): string[] =>
	matchesOf(PY_FROM_RELATIVE, code)
		.flatMap((m) => importItems(firstGroup(m)))
		.map((words) => (words[1] === "as" ? words[2] : words[0]) ?? "")
		.filter((name) => /^[A-Za-z]\w*$/.test(name));

/** A Python module's public names, and whether they were guessed. A literal
    `__all__` never mutated gives its names; with no `__all__` at all, the top-level
    names (topNames), and in a package's `__init__.py` (`barrel`) also the names its
    top-level relative imports bind. Guessed when `__all__` is not such a literal, or
    the module has a star import or other top-level syntax the reader does not read
    (PY_UNREAD), a `def` or `class` under a module-level `try:` or `if`
    (defUnderBlock), or a triple-quoted string never closes. */
export const pyExports = (
	text: string,
	{ barrel = false }: { readonly barrel?: boolean } = {},
): { readonly names: string[]; readonly guessed: boolean } => {
	const { code, unsure } = withoutTriples(text);
	const all = literalAll(code);
	if (all !== null) return { names: sorted(all), guessed: unsure };
	const unread =
		PY_ALL.test(code) ||
		PY_UNREAD.some((re) => re.test(code)) ||
		defUnderBlock(code);
	const imported = barrel ? relativeBound(code) : [];
	return {
		names: sorted([...topNames(code), ...imported]),
		guessed: unsure || unread,
	};
};

/** The items of a `from ... import` list, one line or a parenthesised list over
    several, each as its words (`b as c` is `["b", "as", "c"]`); comments left out. */
const importItems = (list: string): string[][] =>
	list
		.replace(/#[^\n]*/g, "")
		.replace(/[()]/g, "")
		.split(",")
		.map((item) => item.trim().split(/\s+/));

/** The plain names a `from ... import` list imports (an alias's source name; `*` and
    anything else left out). */
const importedNames = (list: string): string[] =>
	importItems(list)
		.map((words) => words[0] ?? "")
		.filter((name) => /^\w+$/.test(name));

/** The modules a Python module imports names from, `from . import x` read as `.x`;
    each imported name of `from .sub import x` is also kept as the child module
    `.sub.x`, which it is when no symbol `x` shadows it (the caller keeps only the
    candidates that are tracked files). */
export const pyReexports = (text: string): string[] =>
	matchesOf(PY_FROM, text).flatMap((m) => {
		const from = firstGroup(m);
		const names = importedNames(m[2] ?? "");
		if (/^\.+$/.test(from)) return names.map((name) => `${from}${name}`);
		return [from, ...names.map((name) => `${from}.${name}`)];
	});
