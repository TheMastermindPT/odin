// vitest-configs.mjs: which Vitest config of a run folder holds a test file, read as text,
// never run (odin#134). Vitest reads `vitest.config.*`, else `vite.config.*`, by itself;
// any other (`vitest.integration.config.ts`, `vitest.config.e2e.ts`) must be passed with
// `--config`, or a test that only it includes is never collected.
//
// A config holds a file when its `test.include` matches it and its `test.exclude` does not,
// both lists of plain strings, or left out (Vitest's own default). Anything else (a list
// built in code, a spread, `mergeConfig`, `projects`, a `root` or `dir`) is not told.
//
// A re-proof asks Vitest itself then (reprove-vitest.mjs).
//
// Importable: vitestConfigFor, configsOf.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, posix } from "node:path";
import { matchesGlob } from "./odin-config.mjs";
import { arrayAt, codeOf, withoutComments } from "./playwright-configs.mjs";

// In the order Vitest looks for them.
const DEFAULT_NAMES = ["vitest", "vite"].flatMap((name) =>
	["ts", "mts", "cts", "js", "mjs", "cjs"].map(
		(ext) => `${name}.config.${ext}`,
	),
);
const OTHER_NAME =
	/^vitest(?:[.-][\w.-]+)?\.config(?:\.[\w-]+)*\.(?:ts|mts|cts|js|mjs|cjs)$/;
const DEFAULT_INCLUDE = ["**/*.{test,spec}.?(c|m)[jt]s?(x)"];
/** What makes the files of a config depend on more than its own two lists. */
const ELSEWHERE = /\b(?:mergeConfig|extends|projects|workspace|root|dir)\b/;
const DEFAULT_EXCLUDES = /^\.\.\.(?:configDefaults\.exclude|defaultExclude)$/;
const PLAIN_STRING = /^(['"`])([^'"`\\$]*)\1$/;

/** `glob` as the globs matchesGlob reads, its `{a,b}`, `?(a|b)` and `[ab]` written out. */
const expanded = (glob) => {
	const braces = glob
		.replace(
			/([?@])\(([^()]*)\)/g,
			(_, kind, list) =>
				`{${kind === "?" ? "," : ""}${list.replaceAll("|", ",")}}`,
		)
		.replace(/\[([A-Za-z0-9]+)\]/g, (_, chars) => `{${[...chars].join(",")}}`);
	const [whole, list] = /\{([^{}]*)\}/.exec(braces) ?? [];
	if (whole === undefined) return [braces.replace(/^\.\//, "")];
	return list
		.split(",")
		.flatMap((one) => expanded(braces.replace(whole, () => one)));
};

/** True when one of `globs` matches `path`; null when one of them cannot be read. */
const matchesAny = (globs, path) => {
	const all = globs.flatMap(expanded);
	if (all.some((glob) => /[!()[\]{}]/.test(glob))) return null;
	return all.some((glob) => matchesGlob(glob, path));
};

/** The plain strings of the list `name` among the `properties` of a config's `test`, or
    `none` when it is not there; null for any other value. */
const listOf = (properties, name, none) => {
	const own = properties.filter((p) => new RegExp(`^['"]?${name}\\b`).test(p));
	if (own.length === 0) return none;
	const open = /^['"]?\w+['"]?\s*:\s*\[/.exec(own[0]);
	const array = open && arrayAt(own[0], open[0].length - 1);
	if (own.length > 1 || !array || own[0].slice(array.end).trim() !== "")
		return null;
	const items = array.elements
		.filter((item) => name !== "exclude" || !DEFAULT_EXCLUDES.test(item))
		.map((item) => PLAIN_STRING.exec(item)?.[2]);
	return items.includes(undefined) ? null : items;
};

/** The properties of the config's `test` object, `[]` when it has none, or null when they
    cannot be read. */
const testProperties = (source) => {
	const code = withoutComments(source);
	const plain = codeOf(source);
	if (ELSEWHERE.test(plain)) return null;
	const mentions = plain.match(/\btest\b/g)?.length ?? 0;
	if (mentions === 0) return plain.includes("...") ? null : [];
	const at = /\btest\s*:\s*\{/.exec(code);
	const object = at && arrayAt(code, at.index + at[0].length - 1);
	if (mentions > 1 || !object) return null;
	return object.elements.some((p) => p.startsWith("..."))
		? null
		: object.elements;
};

/** True when the config whose text is `source` holds the file at `path` (from the config's
    folder), false when it does not, null when that cannot be told. */
const holdsFile = (source, path) => {
	const properties = testProperties(source);
	if (properties === null) return null;
	const include = listOf(properties, "include", DEFAULT_INCLUDE);
	const exclude = listOf(properties, "exclude", []);
	if (include === null || exclude === null) return null;
	const [isIn, isOut] = [include, exclude].map((l) => matchesAny(l, path));
	if (isIn === false || isOut === true) return false;
	return isIn === null || isOut === null ? null : true;
};

/** The Vitest configs in `folder`: `own`, the one Vitest reads by itself (a list of one or
    none), and `others`. */
export const configsOf = (folder) => {
	const names = existsSync(folder) ? readdirSync(folder) : [];
	return {
		own: DEFAULT_NAMES.filter((name) => names.includes(name)).slice(0, 1),
		others: names.filter(
			(name) => OTHER_NAME.test(name) && !DEFAULT_NAMES.includes(name),
		),
	};
};

/** What to pass Vitest, run from `folder` of the repository at `root`, for the test at
    `path` (both from the root): `{ config }`, the one config that holds it when Vitest would
    not read that one by itself; `{ untold }`, why that cannot be told; or `{}`. */
export const vitestConfigFor = (root, folder, path) => {
	const { own, others } = configsOf(join(root, folder));
	if (others.length === 0) return {};
	const file = posix.relative(`/${folder}`, `/${path}`);
	const told = (name) =>
		holdsFile(readFileSync(join(root, folder, name), "utf-8"), file);
	const byOwn = own.map(told)[0];
	if (byOwn === true) return {};
	const answers = others.map(told);
	// No other holds it: Vitest's own config is the only one that may, or there is none.
	if (byOwn !== false && answers.every((holds) => holds === false)) return {};
	const holders = others.filter((_, at) => answers[at]);
	if (byOwn !== null && holders.length === 1) return { config: holders[0] };
	const all = [...own, ...others];
	return {
		untold: `which Vitest config holds ${path} cannot be told without running one (${all.join(", ")}), so the line names none: when its run collects no test there, odin reprove-red asks Vitest which one does and runs with that; it says so when it cannot choose, and --config <file> after \`run\` is then yours to add`,
	};
};
