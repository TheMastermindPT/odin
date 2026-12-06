// surface-names.ts: the light JS/TS parsers `odin surface` (surface.ts) reads a
// module's public names with, from its text only: the module is never run or imported
// (the Python ones are surface-python.ts's).
//   jsExports    the names a JS/TS module exports: `export function|class|type|
//                interface|enum|namespace <name>` (with async, declare, abstract, const
//                enum), every binding of `export const|let|var` (surface-bindings.ts:
//                each declarator, destructuring too; one it cannot read marks the read
//                `guessed`), `export { a, b as c }` (type-only too), `export default`
//                as `default`, `export * as ns` as `ns`, and `export * from "<src>"` as
//                the name `* from <src>`, never followed. Comments and template text
//                are blanked first (surface-js.ts lexJs), string and regex aware.
//                CommonJS, `export =`, two exports on one line and an unsure lex mark
//                the read `guessed`.
//   jsReexports  the sources a module re-exports from (`export ... from "<src>"`, and
//                `import * as N from "<src>"` when `export { N }` or `export default
//                N` exports it).
// Every list is sorted and has no repeats, except the re-export sources, kept in order.

import { declaredNames } from "./surface-bindings.ts";
import { lexJs, maskJs } from "./surface-js.ts";

const JS_DECLARED =
	/^[ \t]*export[ \t]+(?:declare[ \t]+)?(?:abstract[ \t]+)?(?:async[ \t]+)?(?:function\*?|const[ \t]+enum|class|type|interface|enum|namespace)[ \t*]*([A-Za-z_$][\w$]*)/gm;
/** An exported `const`, `let` or `var` statement (never `const enum`), whose bindings
    surface-bindings.ts reads. */
const JS_BINDINGS =
	/^[ \t]*export[ \t]+(declare[ \t]+)?(const|let|var)\b(?![ \t]+enum\b)/gm;
const JS_DEFAULT = /^[ \t]*export[ \t]+default\b/m;
const JS_LIST = /^[ \t]*export[ \t]+(?:type[ \t]*)?\{([^}]*)\}/gm;
const JS_STAR =
	/^[ \t]*export[ \t]*\*[ \t]*(?:as[ \t]+([A-Za-z_$][\w$]*)[ \t]+)?from[ \t]*["']([^"']+)["']/gm;
const JS_FROM = /^[ \t]*export\b[^;]*?\bfrom[ \t]*["']([^"']+)["']/gm;
/** Export forms the reader does not read, each making the read guessed: CommonJS
    (`module.exports`, `exports.<name>` or `exports[...]`, `export =`), and an
    `export` after another statement on its line. */
const JS_UNREAD: readonly RegExp[] = [
	/\bmodule\s*\.\s*exports\b/,
	/(?<![.\w$])exports\s*[.[]/,
	/^[ \t]*export[ \t]*=(?!=)/m,
	/[;}][ \t]*export\b/,
];

/** The names, sorted, without repeats. */
export const sorted = (names: Iterable<string>): string[] =>
	[...new Set(names)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** The exported name of one `export { ... }` item: `a`, `type a`, `a as c`. */
const listName = (item: string): string | null => {
	const words = item.trim().split(/\s+/).filter(Boolean);
	const plain =
		words[0] === "type" && words.length > 1 ? words.slice(1) : words;
	const name = plain[1] === "as" ? plain[2] : plain[0];
	return name === undefined || name === "" ? null : name;
};

/** Every match of the global regex `re` in `text`. */
export const matchesOf = (re: RegExp, text: string): RegExpExecArray[] => [
	...text.matchAll(re),
];

/** A match's first capture group, `""` when it took none. */
export const firstGroup = (m: RegExpExecArray): string => m[1] ?? "";

/** The names a JS/TS module exports, sorted, and whether a binding could not be read
    (`guessed`). */
export const jsExports = (
	text: string,
): { readonly names: string[]; readonly guessed: boolean } => {
	const { code, bare, unsure } = lexJs(text);
	const bound = matchesOf(JS_BINDINGS, bare).map((m) =>
		declaredNames(
			{ s: bare, at: m.index + m[0].length },
			m[1] === undefined && m[2] === "const",
		),
	);
	const declared = matchesOf(JS_DECLARED, code).map(firstGroup);
	const listed = matchesOf(JS_LIST, code).flatMap((m) =>
		firstGroup(m)
			.split(",")
			.flatMap((item) => listName(item) ?? []),
	);
	const stars = matchesOf(JS_STAR, code).map((m) =>
		m[1] === undefined ? `* from ${m[2] ?? ""}` : m[1],
	);
	const fallback = JS_DEFAULT.test(code) ? ["default"] : [];
	const names = sorted(
		[
			...bound.flatMap((b) => b.names),
			...declared,
			...listed,
			...stars,
			...fallback,
		].filter((name) => name !== ""),
	);
	const unread = unsure || JS_UNREAD.some((re) => re.test(bare));
	return { names, guessed: unread || bound.some((b) => b.guessed) };
};

/** A namespace import, `import * as N from "<src>"`. */
const JS_NAMESPACE =
	/^[ \t]*import[ \t]*\*[ \t]*as[ \t]+([A-Za-z_$][\w$]*)[ \t]+from[ \t]*["']([^"']+)["']/gm;
const JS_DEFAULT_NAME =
	/^[ \t]*export[ \t]+default[ \t]+([A-Za-z_$][\w$]*)[ \t]*;?[ \t]*$/gm;

/** The local names a module exports by name: each `export { a, b as c }` item's
    first name, and `export default N`. */
const localExported = (code: string): Set<string> =>
	new Set([
		...matchesOf(JS_LIST, code).flatMap((m) =>
			firstGroup(m)
				.split(",")
				.map(
					(item) =>
						item
							.trim()
							.split(/\s+/)
							.filter((w) => w !== "type")[0] ?? "",
				),
		),
		...matchesOf(JS_DEFAULT_NAME, code).map(firstGroup),
	]);

/** The sources a JS/TS module re-exports from, in order: `export ... from "<src>"`,
    then each namespace import (`import * as N from "<src>"`) whose `N` a later
    `export { N }` or `export default N` exports. */
export const jsReexports = (text: string): string[] => {
	const code = maskJs(text);
	const exported = localExported(code);
	const namespaces = matchesOf(JS_NAMESPACE, code)
		.filter((m) => exported.has(firstGroup(m)))
		.map((m) => m[2] ?? "");
	return [
		...new Set([...matchesOf(JS_FROM, code).map(firstGroup), ...namespaces]),
	];
};
