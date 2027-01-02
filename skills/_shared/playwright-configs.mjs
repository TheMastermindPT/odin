// playwright-configs.mjs: which files are Playwright configs, read as text, never run
// (odin#68). A config is a `*.config.{ts,js,mjs,cjs,mts,cts}` file named
// `playwright*.config.*`, or one whose code imports `@playwright/test` or
// `@playwright/experimental-ct-*` for a value: `import ... from`, `export ... from`, a bare
// `import`, `require(...)` or `import(...)`. `import type ...`, and an import list of
// `type X` names only, bring no value and never count. Comments are blanked and string
// and template literals stood in for first, so import text in a comment or inside a string
// never counts. `vite.config.*` and `vitest.config.*` are never Playwright's, whatever they
// import (`devices` for browser mode). Only config files are read: a test file holds the
// import as a string often enough (Odin's own tests do) to make a text match there wrong.
//
// A config not named `playwright.config.*` must be passed to Playwright (`--config`);
// isDefaultName tells which.
//
// Importable: withoutComments, codeOf, arrayAt, importsPlaywright, isPlaywrightConfig,
// configsIn, isDefaultName.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const EXTS = "(?:ts|js|mjs|cjs|mts|cts)";
const CONFIG_FILE = new RegExp(String.raw`\.config\.${EXTS}$`);
const PLAYWRIGHT_NAME = new RegExp(String.raw`^playwright.*\.config\.${EXTS}$`);
const DEFAULT_NAME = new RegExp(String.raw`^playwright\.config\.${EXTS}$`);
const PLAYWRIGHT_MODULE = /^@playwright\/(?:test|experimental-ct-[\w-]+)$/;
// Vite's and Vitest's own configs may import from Playwright (`devices` for browser
// mode) and are never Playwright's.
const VITE_NAME = /^(?:vite|vitest)\.config\./;

// A comment (group 1) or a string or template literal (group 2), whichever starts first.
const COMMENT_OR_LITERAL =
	/(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)/g;

// In code whose literals are `\0<n>\0` placeholders: an import with a clause and a
// module, an export of a clause from a module, a bare import, a require call or a
// dynamic import call (module names written as quoted strings), with the
// clause (undefined when there is none) and the module's placeholder number.
const MODULE_REF =
	/\b(?:import|export)\s+([^\0;]*?)\s*from\s*\0(\d+)\0|\bimport\s*\0(\d+)\0|\b(?:require|import)\s*\(\s*\0(\d+)\0\s*\)/g;

/** `source` with its comments blanked and its string literals kept, so a name in a
    comment never counts and a `//` inside a string (a URL) is never a comment. */
export const withoutComments = (source) =>
	source.replace(COMMENT_OR_LITERAL, (whole, comment) =>
		comment ? " " : whole,
	);

// A string literal, or one bracket or comma, of comment-free config code.
const ARRAY_TOKEN =
	/'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`|[[\]{}(),]/g;
const OPENERS = new Set(["[", "{", "("]);
const CLOSERS = new Set(["]", "}", ")"]);

/** The array or object whose bracket is at `open` in `code`: `{ elements, end }`, its
    elements' source texts and the index just past its end; undefined when it never closes.
    Brackets and commas inside strings never count. */
export const arrayAt = (code, open) => {
	const elements = [];
	let start = open + 1;
	for (const mark of ownMarks(code, open)) {
		elements.push(code.slice(start, mark.index).trim());
		if (mark[0] !== ",")
			return { elements: elements.filter(Boolean), end: mark.index + 1 };
		start = mark.index + 1;
	}
	return undefined;
};

/** The commas and closing brackets at the own depth of the array whose `[` is at
    `open` in `code`, in order (regex matches, so each has its `index`). */
function* ownMarks(code, open) {
	let depth = 0;
	const tokens = new RegExp(ARRAY_TOKEN.source, "g");
	tokens.lastIndex = open + 1;
	for (let m = tokens.exec(code); m; m = tokens.exec(code)) {
		const token = m[0];
		if (OPENERS.has(token)) depth++;
		else if (depth > 0) depth -= CLOSERS.has(token) ? 1 : 0;
		else if (token === "," || CLOSERS.has(token)) yield m;
	}
}

/** `source` with its comments blanked and each string or template literal replaced by
    `\0<n>\0`: `{ code, strings }`, `strings[n]` the text of a quoted string, null for a
    template literal (never a module name). Import text inside a literal is then no
    import. */
const withPlaceholders = (source) => {
	const strings = [];
	const code = source.replace(
		COMMENT_OR_LITERAL,
		(_whole, comment, literal) => {
			if (comment) return " ";
			strings.push(literal.startsWith("`") ? null : literal.slice(1, -1));
			return `\0${strings.length - 1}\0`;
		},
	);
	return { code, strings };
};

/** The code of `source` alone, without what its comments and literals say. */
export const codeOf = (source) => withPlaceholders(source).code;

/** True when an import clause brings types only: `type X`, `type { A }`, or `{ type A,
    type B }`. */
const typeOnly = (clause) => {
	const text = clause.trim();
	if (/^type\s/.test(text)) return true;
	const list = /^\{([\s\S]*)\}$/.exec(text);
	if (list === null) return false;
	const names = list[1]
		.split(",")
		.map((name) => name.trim())
		.filter(Boolean);
	return names.length > 0 && names.every((name) => /^type\s/.test(name));
};

/** True when `source` imports a Playwright test module for a value (see the header). */
export const importsPlaywright = (source) => {
	const { code, strings } = withPlaceholders(source);
	return [...code.matchAll(MODULE_REF)].some((m) => {
		const module = strings[Number(m[2] ?? m[3] ?? m[4])];
		if (module === null || !PLAYWRIGHT_MODULE.test(module)) return false;
		return m[1] === undefined || !typeOnly(m[1]);
	});
};

/** True when `name` is Playwright's default config name, which needs no `--config`. */
export const isDefaultName = (name) => DEFAULT_NAME.test(name);

/** True when the file `path` (from `root`) is a Playwright config (see the header); a
    file that cannot be read is none. */
export const isPlaywrightConfig = (root, path) => {
	const name = path.split("/").at(-1);
	if (!CONFIG_FILE.test(name) || VITE_NAME.test(name)) return false;
	if (PLAYWRIGHT_NAME.test(name)) return true;
	try {
		return importsPlaywright(readFileSync(join(root, path), "utf-8"));
	} catch {
		return false;
	}
};

/** The names of the Playwright configs in the folder `dir` (from `root`, `""` for the
    root), sorted; none when the folder cannot be read. */
export const configsIn = (root, dir) => {
	let entries;
	try {
		entries = readdirSync(join(root, dir), { withFileTypes: true });
	} catch {
		return [];
	}
	return entries
		.filter((entry) => entry.isFile())
		.map((entry) => entry.name)
		.filter((name) => isPlaywrightConfig(root, dir ? `${dir}/${name}` : name))
		.sort();
};
