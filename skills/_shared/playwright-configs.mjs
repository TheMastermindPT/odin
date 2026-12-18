// playwright-configs.mjs: which files are Playwright configs, read as text, never run
// (odin#68). A config is a `*.config.{ts,js,mjs,cjs,mts,cts}` file named
// `playwright*.config.*`, or one whose code imports `@playwright/test` or
// `@playwright/experimental-ct-*` for a value: `import ... from`, `export ... from`, a bare
// `import`, `require(...)` or `import(...)`. `import type ...`, and an import list of
// `type X` names only, bring no value and never count. Comments are blanked first, so an
// import in a comment never counts. Only config files are read: a test file holds the
// import as a string often enough (Odin's own tests do) to make a text match there wrong.
//
// A config not named `playwright.config.*` must be passed to Playwright (`--config`);
// isDefaultName tells which.
//
// Importable: withoutComments, importsPlaywright, isPlaywrightConfig, configsIn,
// isDefaultName.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const EXTS = "(?:ts|js|mjs|cjs|mts|cts)";
const CONFIG_FILE = new RegExp(String.raw`\.config\.${EXTS}$`);
const PLAYWRIGHT_NAME = new RegExp(String.raw`^playwright.*\.config\.${EXTS}$`);
const DEFAULT_NAME = new RegExp(String.raw`^playwright\.config\.${EXTS}$`);
const PLAYWRIGHT_MODULE = /^@playwright\/(?:test|experimental-ct-[\w-]+)$/;

// `import <clause> from "m"`, `export <clause> from "m"`, `import "m"`, `require("m")`,
// `import("m")`: the clause (undefined when there is none) and the module.
const MODULE_REF =
	/\b(?:import|export)\s+([^'"`;]*?)\s*from\s*(['"])([^'"\n]+)\2|\bimport\s*(['"])([^'"\n]+)\4|\b(?:require|import)\s*\(\s*(['"])([^'"\n]+)\6\s*\)/g;

/** `source` with its comments blanked and its string literals kept, so a name in a
    comment never counts and a `//` inside a string (a URL) is never a comment. */
export const withoutComments = (source) => {
	const pattern =
		/(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`)/g;
	return source.replace(pattern, (whole, comment) => (comment ? " " : whole));
};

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
export const importsPlaywright = (source) =>
	[...withoutComments(source).matchAll(MODULE_REF)].some((m) => {
		const module = m[3] ?? m[5] ?? m[7];
		if (!PLAYWRIGHT_MODULE.test(module)) return false;
		return m[1] === undefined || !typeOnly(m[1]);
	});

/** True when `name` is Playwright's default config name, which needs no `--config`. */
export const isDefaultName = (name) => DEFAULT_NAME.test(name);

/** True when the file `path` (from `root`) is a Playwright config (see the header); a
    file that cannot be read is none. */
export const isPlaywrightConfig = (root, path) => {
	const name = path.split("/").at(-1);
	if (!CONFIG_FILE.test(name)) return false;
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
