// skills/_shared/js-import-red.mjs — whether a Vitest or Playwright load failure in a
// reprove-red run is the slice's expected red (W3a S1), the JS/TS parallel of
// import-red.mjs. A spec that imports a module the slice adds cannot load at the base, so
// the runner writes a file-level load record (named after its file) instead of running
// its tests. Such a record is red only when its error names a module whose path, read
// from the importing file, resolves to a file the slice adds (one at the slice commit,
// none of its candidates at the base), or a native ESM missing export of a name the slice
// adds to that file (as import-red.mjs's addedName). Every other load failure — a missing
// package, a module that exists at the base or that the slice does not add, a syntax or
// transform error, a runtime throw while loading, an unresolved alias, an absolute path
// outside the scratch copy — is not red, and its line names why
// (degrade-distinguishes-broken). Each record is judged alone, so one red file never
// makes another red.
//
// A load record is one the Jest or Playwright reader marks (`load`), or a failed JUnit
// record named after a file the run selected (jsLoadRecords).
//
// Paths are the top folder's (the repository root's): an absolute path inside the
// scratch copy loses the copy's folder, and a path relative to the run folder (a report's
// classname, Vite's `from "<file>"`) gets the run folder's place in the copy
// (`runPrefix`, "" for the top folder) in front. A path Vitest writes from the Vite root
// (`/src/cart`) is read from the importing file's own text (fromViteRoot).
//
// Importable: jsLoadRecords, judgeJsLoads, candidatesOf.

import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import { unoverlaidWhy } from "./import-red.mjs";
import { extOf, JS_CODE_EXTS } from "./source-vocab.mjs";

const NOT_IMPORT = "not an import of something the slice adds";

/** The error forms that name a missing module, each as `{ spec, from?, name?,
    package? }` (`from`: the importing file, when the message names one). */
const ERROR_FORMS = [
	{
		re: /Cannot find package '([^']+)'/,
		of: (m) => ({ spec: m[1], package: true }),
	},
	{
		re: /Failed to resolve import "([^"]+)" from "([^"]+)"/,
		of: (m) => ({ spec: m[1], from: m[2] }),
	},
	{
		re: /Cannot find module '([^']+)'(?: imported from (.+))?/,
		of: (m) => ({ spec: m[1], from: m[2] }),
	},
	{
		re: /Failed to load url (\S+) \(resolved id: [^)]*\)(?: in (.+?))?(?:\. Does the file exist\?)?$/,
		of: (m) => ({ spec: m[1], from: m[2] }),
	},
	{
		re: /(?:SyntaxError:\s*)?The requested module '([^']+)' does not provide an export named '([^']+)'/,
		of: (m) => ({ spec: m[1], name: m[2] }),
	},
];

/** The missing-module error a load failure's first line states, or undefined. */
const errorOf = (text) => {
	for (const { re, of } of ERROR_FORMS) {
		const match = re.exec(text);
		if (match) return of(match);
	}
	return undefined;
};

/** The importing file a CommonJS error's require stack names first (Playwright's form
    of a missing module names no `imported from`). */
const requireStackOf = (detail) =>
	/\nRequire stack:\r?\n- ([^\r\n]+)/.exec(detail ?? "")?.[1];

const slashed = (path) => path.replace(/\\/g, "/");

/** A `file://` URL's path, its percent-encoding decoded (a drive-letter URL read as
    Windows's on any host), any other path as given. A URL Node cannot read (a host
    other than localhost on a POSIX path) falls back to its text after `file://`. */
const fromUrl = (path) => {
	if (!path.startsWith("file://")) return path;
	try {
		return fileURLToPath(path, { windows: /^file:\/\/\/[A-Za-z]:/.test(path) });
	} catch {
		return path.slice("file://".length).replace(/^\/(?=[A-Za-z]:)/, "");
	}
};

const isAbsolutePath = (path) => /^(\/|[A-Za-z]:\/)/.test(path);

/** True for a bare specifier: not relative, not absolute, not a URL. */
const isBare = (spec) =>
	!/^(\.{1,2}($|[\\/])|[\\/]|[A-Za-z]:[\\/]|file:)/.test(spec);

// A package name: an optional `@scope/`, then a name, then perhaps a subpath.
const PACKAGE_NAME = /^(@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*(\/|$)/i;

/** Why a bare specifier is not red: a missing package, else an unresolved alias. */
const bareWhy = (spec) =>
	PACKAGE_NAME.test(spec)
		? `missing package '${spec}'`
		: `unresolved specifier '${spec}' (alias or missing package; only relative or scratch-local paths prove import red)`;

/** `path` (absolute, slashed) from the top folder when it is inside the scratch copy,
    else undefined; a drive-letter path compares without case, as Windows does. */
const insideScratch = (path, scratch) => {
	const root = slashed(scratch).replace(/\/$/, "");
	const fold = /^[A-Za-z]:/.test(root) ? (s) => s.toLowerCase() : (s) => s;
	return fold(path).startsWith(`${fold(root)}/`)
		? path.slice(root.length + 1)
		: undefined;
};

/** A path as `{ path }` from the top folder, or `{ why }` when it leaves the copy: an
    absolute one inside the scratch copy, or one relative to the run folder. */
const topPathOf = (raw, { scratch, runPrefix }) => {
	const path = slashed(fromUrl(raw));
	if (!isAbsolutePath(path)) return within(posix.join(runPrefix, path), raw);
	const inside = insideScratch(path, scratch);
	return inside === undefined
		? { why: `absolute path outside the scratch copy: ${path}` }
		: within(inside, raw);
};

/** `{ path }` for a joined path inside the top folder, else `{ why }`. */
const within = (joined, given) => {
	const path = posix.normalize(joined).replace(/\/$/, "");
	return path === ".." || path.startsWith("../")
		? { why: `path escapes the repository: ${given}` }
		: { path };
};

/** The file `spec` is imported from: the one the message names (or its require stack),
    else the spec file (the record's classname, from the run folder). */
const importerOf = (error, record, place) => {
	const from = error.from ?? requireStackOf(record.detail);
	return from === undefined
		? { path: posix.join(place.runPrefix, record.classname) }
		: topPathOf(from.trim(), place);
};

const withoutQuery = (spec) => spec.replace(/[?#].*$/, "");

/** The path a specifier names once every leading `../` is gone, `/` before it. */
const cutPath = (joined) =>
	`/${posix.normalize(joined).replace(/^(\.\.\/)+/, "")}`;

/** The path from the top folder of a module Vitest names from the Vite root (`/src/cart`:
    it writes so in a file that calls `vi.mock` or `vi.doMock`), or undefined when the
    importing file `importer` names no such module. The root is not in the message, and
    Vite cuts a `../` that climbs over it, so the path is read from the importer's own
    text: the one relative specifier there that the message can stand for. Two such are
    `{ why }`, since nobody can tell which one is missing. A path the file writes like that
    itself is what it says. */
const fromViteRoot = (rooted, importer, { files, trees }) => {
	if (!files.commit.has(importer)) return undefined;
	const text = trees.textAt(trees.commit, importer);
	const isWritten = ['"', "'", "`"].some((q) => text.includes(`${q}${rooted}`));
	if (isWritten) return undefined;
	const dir = posix.dirname(importer);
	const could = new Map();
	for (const [, , quoted] of text.matchAll(/(["'`])(\.{1,2}\/[^"'`\n]+)\1/g)) {
		const spec = withoutQuery(quoted);
		const joined = posix.join(dir, spec);
		if (cutPath(joined).endsWith(rooted)) could.set(joined, spec);
	}
	const specs = [...could.values()];
	if (specs.length > 1)
		return { why: `${rooted} could be ${specs.join(" or ")}` };
	const [joined] = could.keys();
	return joined === undefined ? undefined : within(joined, specs[0]);
};

/** The path `spec`, imported from the file `importer`, names from the top folder, its
    `?query` and `#hash` dropped, or `{ why }`. */
const targetOf = (spec, importer, context) => {
	const clean = withoutQuery(spec);
	const path = slashed(fromUrl(clean));
	if (!isAbsolutePath(path))
		return within(posix.join(posix.dirname(importer), path), clean);
	const placed = topPathOf(path, context);
	return placed.why !== undefined && path.startsWith("/")
		? (fromViteRoot(path, importer, context) ?? placed)
		: placed;
};

// A specifier's own code extension and the ones a resolver swaps it for (TypeScript's
// ESM style: `./cart.js` names `cart.ts`); another code extension names its file exactly.
const SWAPS = {
	js: ["js", "ts", "tsx", "jsx"],
	mjs: ["mjs", "mts"],
	cjs: ["cjs", "cts"],
	jsx: ["jsx", "tsx"],
};
// Extensions that name a file exactly and are never swapped or extended.
const EXACT = new Set([
	...JS_CODE_EXTS,
	...["json", "css", "scss", "sass", "less", "styl", "html", "svg", "wasm"],
	...["node", "vue", "svelte", "astro", "txt", "md", "yaml", "yml"],
	...["graphql", "gql", "png", "jpg", "jpeg", "gif", "webp"],
]);
const NO_EXTENSION = [
	"",
	...JS_CODE_EXTS.map((ext) => `.${ext}`),
	...JS_CODE_EXTS.map((ext) => `/index.${ext}`),
];

/** The files a specifier's path can name. A name with no extension it knows
    (`cart`, `cart.page`) gets every code extension, then a folder's index file. */
export const candidatesOf = (path) => {
	const ext = extOf(path);
	if (Object.hasOwn(SWAPS, ext)) {
		const stem = path.slice(0, -ext.length);
		return SWAPS[ext].map((swap) => `${stem}${swap}`);
	}
	if (EXACT.has(ext)) return [path];
	return NO_EXTENSION.map((suffix) => `${path}${suffix}`);
};

/** A missing module at `path`: red when a candidate is a file the slice adds, none
    exists at the base, and it is not an un-overlaid test-support file. */
const judgeModule = (path, { files, notOverlaid }) => {
	const candidates = candidatesOf(path);
	const atBase = candidates.find((file) => files.base.has(file));
	if (atBase) return { red: false, why: `exists at the base: ${atBase}` };
	const added = candidates.find((file) => files.commit.has(file));
	if (!added) return { red: false, why: `not a file the slice adds: ${path}` };
	if (notOverlaid.has(added)) {
		return { red: false, why: unoverlaidWhy(added) };
	}
	return { red: true, why: `the slice adds ${added}` };
};

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A missing export `name` of the module at `path`: red when the module's file exists at
    both revisions, `name` is a word in it at the commit only, and it is not an
    un-overlaid test-support file. */
const judgeExport = (path, name, { files, trees, notOverlaid }) => {
	const file = candidatesOf(path).find(
		(candidate) => files.base.has(candidate) && files.commit.has(candidate),
	);
	const notAdded = {
		red: false,
		why: `${name} is not a name the slice adds to ${file ?? path}`,
	};
	if (!file) return notAdded;
	const word = new RegExp(`(?<![\\w$])${escapeRegExp(name)}(?![\\w$])`);
	if (word.test(trees.textAt(trees.base, file))) return notAdded;
	if (!word.test(trees.textAt(trees.commit, file))) return notAdded;
	if (notOverlaid.has(file)) {
		return { red: false, why: unoverlaidWhy(file) };
	}
	return { red: true, why: `the slice adds ${name} in ${file}` };
};

/** One load record's `{ red, why }`. */
const judgeLoad = (text, record, context) => {
	const error = errorOf(text);
	if (!error) return { red: false, why: NOT_IMPORT };
	if (error.package || isBare(error.spec))
		return { red: false, why: bareWhy(error.spec) };
	const importer = importerOf(error, record, context);
	if (importer.why) return { red: false, why: importer.why };
	const target = targetOf(error.spec, importer.path, context);
	if (target.why) return { red: false, why: target.why };
	return error.name === undefined
		? judgeModule(target.path, context)
		: judgeExport(target.path, error.name, context);
};

/** A report's file-level load records: those a reader built as one on purpose (`load`:
    the Jest and Playwright readers), and a failed JUnit record named after a file the
    run selected (`selected`: its `{tests}` paths, from the run folder, as the report
    names them; Vitest's). A JUnit failure named after its own title (mocha-junit-reporter
    or jest-junit writing a top-level test with classname and name alike) is a test's
    failure, never a load. */
export const jsLoadRecords = (records, selected) =>
	records.filter(
		(r) =>
			r.load === true ||
			(r.failed && r.classname === r.name && selected.has(r.classname)),
	);

/** Each load record judged alone: `{ red, redFiles, lines }` — `red` when there is one
    and every one is the slice's import red, `redFiles` the red records' files (as the
    report names them), one `load-error: <file>: <error> (<why>)` line per record (its
    file from the top folder). `trees` holds `baseFiles`, `commitFiles`, `base`, `commit`
    and `textAt(rev, path)` (import-red.mjs's); `scratch` is the copy's real path and
    `runPrefix` the run folder's place in it. */
export const judgeJsLoads = (
	loads,
	{ trees, scratch, runPrefix, notOverlaid = [] },
) => {
	const context = {
		trees,
		scratch,
		runPrefix,
		notOverlaid: new Set(notOverlaid),
		files: {
			base: new Set(trees.baseFiles),
			commit: new Set(trees.commitFiles),
		},
	};
	const judged = loads.map((record) => {
		const text = (record.failure ?? "").replace(/\r$/, "").trim();
		const { red, why } = judgeLoad(text, record, context);
		const file = posix.join(runPrefix, record.classname);
		return {
			red,
			file: record.classname,
			line: `load-error: ${file}: ${text} (${why})`,
		};
	});
	return {
		red: judged.length > 0 && judged.every(({ red }) => red),
		redFiles: new Set(judged.filter(({ red }) => red).map(({ file }) => file)),
		lines: [...new Set(judged.map(({ line }) => line))],
	};
};
