// module-users-js.mjs: how a JS/TS file uses another one, for module-users.mjs: what its
// imports say, as ast-grep reads them (facts/js-imports.mjs), and what its strings name.
// A relative import that only one file answers is sure; an alias, a Node subpath, a path
// put together, a pattern or a string may be one.
//
// Importable: JS (the language module-users.mjs asks), stemOf, isFolderFile, quoted,
// withoutDot.

import { basename, posix } from "node:path";
import { astGrepNeeded } from "./ast-grep-tool.mjs";
import { faultOf, findAstGrep } from "./facts/ast-grep-find.mjs";
import { isJs, extOf as jsExtOf, runJsFacts } from "./facts/js.mjs";
import { IMPORTS } from "./facts/js-imports.mjs";
import { candidatesOf } from "./js-import-red.mjs";
import { JS_CODE_EXTS } from "./source-vocab.mjs";

/** A path's file name with no extension. */
export const stemOf = (path) => basename(path).replace(/\.\w+$/, "");

/** True for a file imported by the name of its folder. */
export const isFolderFile = (path) =>
	["index", "__init__"].includes(stemOf(path));

/** `name` as a pattern that matches it alone. */
export const quoted = (name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A joined path with no `./` before it. */
export const withoutDot = (path) => path.replace(/^\.\/|^\.$|^\//, "");

// ---- reading ----

const COMPONENT = /\.(?:vue|svelte)$/;

/** The scripts of a component file, all else blank, so every line stays where it is. */
const scriptsOf = (text) => {
	const blank = (part) => part.replace(/[^\n]/g, " ");
	let out = "";
	let at = 0;
	for (const m of text.matchAll(/(<script\b[^>]*>)([\s\S]*?)<\/script>/gi)) {
		const from = m.index + m[1].length;
		out += blank(text.slice(at, from)) + m[2];
		at = from + m[2].length;
	}
	return out + blank(text.slice(at));
};

/** The file as ast-grep takes it: `{ key, ext, text }`, a component as its scripts. */
const sourceOf = (file, given) => {
	const isPart = COMPONENT.test(file);
	const ext = isPart ? "ts" : jsExtOf(file);
	const text = isPart ? scriptsOf(given) : given;
	return { key: `${ext}\0${text}`, ext, text };
};

/** Asks the ast-grep of the repository at `top` for `sources`; without a usable one it
    throws how to get it, as every read of JS/TS does. */
const ask = (sources, { top, facts }) => {
	const found = findAstGrep({ root: top, configured: facts.astGrep });
	if (found.why !== undefined) throw new Error(astGrepNeeded(found.why));
	const { bin } = found;
	const { files, fault } = runJsFacts({ bin, sources, reader: IMPORTS });
	if (fault !== undefined) throw new Error(astGrepNeeded(faultOf(bin, fault)));
	// A file the parser cannot read still names what its strings name.
	return new Map(
		sources.map(({ key, text }) => {
			const read = files.get(key);
			return [key, read.status === "ok" ? read : { imports: [], code: text }];
		}),
	);
};

// ---- imports ----

const CODE_END = new RegExp(`\\.(?:${JS_CODE_EXTS.join("|")})$`);

/** The parts of the module path `spec`, lower case, with no code extension. */
const partsOf = (spec) =>
	spec
		.replace(/(?<=.)[?#].*$/, "")
		.replace(/\/$/, "")
		.replace(CODE_END, "")
		.toLowerCase()
		.split("/")
		.map((part) => part.replace(/^[#@~]/, ""));

/** The folder a path must name before the name of `target`, or undefined when any will do.
    On the way from the file asked about to who uses its users, a name as common as
    `helpers` says little alone. */
const folderAsked = ({ target, isFollowed }) => {
	const folder = basename(posix.dirname(target));
	const isAny = !isFollowed || isFolderFile(target) || folder === ".";
	return isAny ? undefined : folder.toLowerCase();
};

/** True when `spec`, which is no relative path, may name `at.target`. The part before the
    name may be an alias when it is the first. */
const mayName = (spec, at) => {
	const parts = partsOf(spec);
	const folder = parts.length < 3 ? undefined : folderAsked(at);
	return (
		at.names.some((name) => name.toLowerCase() === parts.at(-1)) &&
		[undefined, parts.at(-2)].includes(folder)
	);
};

/** How the module `spec`, imported by `file`, is `at.target`: "sure", "maybe" or
    undefined. */
const specUse = (spec, file, at) => {
	const { target, files } = at;
	if (!/^\.{1,2}(?:\/|$)/.test(spec))
		return mayName(spec, at) ? "maybe" : undefined;
	const path = posix.join(posix.dirname(file), spec.replace(/[?#].*$/, ""));
	const could = candidatesOf(path.replace(/\/$/, "")).map(withoutDot);
	const isSame = (name) => name.toLowerCase() === target.toLowerCase();
	if (!could.some(isSame)) return undefined;
	const there = could.filter((name) => files.has(name));
	return there.length === 1 && there[0] === target ? "sure" : "maybe";
};

/** True when the text `start`, which the path of a module begins with in `file`, may begin
    the path to `target`. */
const mayStart = (start, file, target) =>
	!start.startsWith(".") ||
	target.startsWith(withoutDot(posix.join(posix.dirname(file), start)));

/** True when a loader's first argument `pattern`, as written in `file`, may name `target`:
    unless it starts in another folder, or ends in a file that is no code. */
const mayLoad = ({ pattern, isFolder }, file, { target }) => {
	const start = /^(["'`])(.*?)(?:\1|\$\{|\*|$)/s.exec(pattern)?.[2] ?? "";
	const end = /(\.\w+)["'`]$/.exec(pattern)?.[1] ?? ".js";
	return (isFolder || CODE_END.test(end)) && mayStart(start, file, target);
};

/** How the import `use` of `file` is of `at.target`. */
const importUse = (use, file, at) => {
	if (use.isType) return undefined;
	if (use.spec === null) return mayLoad(use, file, at) ? "maybe" : undefined;
	const found = specUse(use.spec, file, at);
	return found === "sure" && use.isMaybe ? "maybe" : found;
};

/** What a path or string ends with when it names one of `names`. */
const ending = (names) =>
	`(${names.map(quoted).join("|")})(\\.[A-Za-z]+)?/?["'\`?#]`;

/** A string that ends in a path to `at.target`. */
const namedIn = (at) => {
	const folder = folderAsked(at);
	const before = folder === undefined ? "" : `${quoted(folder)}/`;
	return new RegExp(`/${before}${ending(at.names)}`, "i");
};

/** The uses of `at.target` in one JS/TS file, each `{ line, isSure }`. */
const usesIn = ({ imports, code }, file, at) => {
	const uses = imports.flatMap((use) => {
		const found = importUse(use, file, at);
		return found ? [{ line: use.lines[0], isSure: found === "sure" }] : [];
	});
	// The lines of an import say all in it.
	const isTold = (line) =>
		imports.some(({ lines: [from, to] }) => from <= line && line <= to);
	const isNamed = namedIn(at);
	const strings = code
		.split("\n")
		.map((text, i) => ({ text, line: i + 1 }))
		.filter(({ text, line }) => isNamed.test(text) && !isTold(line))
		.map(({ line }) => ({ line, isSure: false }));
	return [...uses, ...strings];
};

/** JS/TS as module-users.mjs asks it (see there). */
export const JS = {
	sourceOf,
	ask,
	isRead: (file) => isJs(file) || COMPONENT.test(file),
	patterns: ({ target, searched }) => [
		`([/#@~]|(from|import|require)[^A-Za-z0-9_$].*)${ending(searched)}`,
		// `import "."` of an index file beside it.
		...(stemOf(target) === "index" ? ["[\"'`]\\.{1,2}(/\\.\\.)*/?[\"'`]"] : []),
	],
	// A call whose argument is no plain string that ends on its line.
	loaders: [
		"import\\.meta\\.glob|require\\.context",
		"(^|[^A-Za-z0-9_$.])(import|require)[[:space:]]*\\([[:space:]]*([^\"'[:space:])]|$|[\"'][^\"']*[\"'][[:space:]]*([^[:space:]),]|$))",
	],
	loaderFiles: [...JS_CODE_EXTS, "vue", "svelte"].map((ext) => `*.${ext}`),
	usesIn,
	namedIn,
};
