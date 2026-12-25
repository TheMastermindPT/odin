// src-support.mjs: whether a changed file inside a `src` folder is test support that
// `--support` may write into a re-proof's scratch copy (reprove-support.mjs). The copy
// holds the base's code, so production code written there would run the slice's own code
// and prove nothing. That only tests import a file is not enough: production code that a
// slice has not wired in yet looks the same. So the file is taken when all of this holds:
//   - its name says so: a fake, stub, mock, fixture or test helper, or a folder of them;
//   - it is there at the base too, so the base shows who uses it;
//   - a test on the commit imports it, and at the base and on the commit nothing does but
//     tests, the runner's setup files and other such helpers, themselves used like that.
// Otherwise the developer's contract settles it (a `Test support:` line,
// test-contract.mjs), but never for a file that production code surely imports.
//
// Who uses a file is read from text, never resolved: a relative import, or a Python
// import by the module's path, is sure. An alias, a path in a string, a load by a pattern
// or by a name worked out while it runs, or a story may be one, so nobody can tell.
//
// Importable-only: no CLI, no isMain.
// Importable: isSrcCode, srcSupportProblem.

import { execFileSync } from "node:child_process";
import { basename, posix } from "node:path";
import { candidatesOf } from "./js-import-red.mjs";
import {
	extOf,
	isGenerated,
	isPythonTestSupport,
	isTest,
	isTestTree,
	JS_CODE_EXTS,
} from "./source-vocab.mjs";

/** A path inside a `src` folder, at any depth (`packages/app/src/...` too). */
const IN_SRC = /(^|\/)src\//;

/** True for a code file of the run's language inside a `src` folder that is no test and
    no test wiring (`conftest.py`, `__mocks__/`), which a re-proof writes or leaves by
    rules of its own. */
export const isSrcCode = (path, python) => {
	if (!IN_SRC.test(path) || isTest(path)) return false;
	return python
		? extOf(path) === "py" && basename(path) !== "conftest.py"
		: JS_CODE_EXTS.includes(extOf(path)) && !/(^|\/)__mocks__\//.test(path);
};

// ---- the name ----

/** `cartFake.v2` as `cart-fake-v2`. */
const dashed = (name) =>
	name
		.replace(/([a-z0-9])([A-Z])/g, "$1-$2")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter(Boolean)
		.join("-");

const DOUBLE = "fakes?|stubs?|mocks?|fixtures?|testkit";
const HELPER = "test-(?:utils?|helpers?|support|doubles?|kit)";
const SUPPORT_FOLDER = new RegExp(
	`^(?:${DOUBLE}|${HELPER}|tests?|testing|e2e)$`,
);
const SUPPORT_FILE = new RegExp(`(?:^|-)(?:${DOUBLE}|${HELPER})(?:-|$)`);

const stemOf = (path) => basename(path).replace(/\.\w+$/, "");

/** True when a path's name inside its `src` folder says that it is test support. */
const isNamedSupport = (path) => {
	const inside = path.slice(path.lastIndexOf("src/") + 4).split("/");
	const file = dashed(stemOf(path));
	const folders = [...inside.slice(0, -1).map(dashed), file];
	return folders.some((f) => SUPPORT_FOLDER.test(f)) || SUPPORT_FILE.test(file);
};

/** True for a file imported by the name of its folder: its own name finds no user. */
const isFolderFile = (path) => ["index", "__init__"].includes(stemOf(path));

// ---- who uses it ----

const COMMENT_LINE = /^\s*(\/\/|\/\*|\*|#)/;
const IMPORTING =
	/(?:\bfrom|(?<![\w$.])(?:import|require)\s*\(|\bimport)\s*(?:\/\*[^*]*\*\/\s*)*$/;

/** Every quoted string of `text` outside comment lines, as `{ value, isImport }`. */
const quotedIn = (text) =>
	[...text.matchAll(/(["'`])([^"'`\n]+)\1/g)].flatMap((m) => {
		const before = text.slice(Math.max(0, m.index - 200), m.index);
		const line = before.slice(before.lastIndexOf("\n") + 1);
		return COMMENT_LINE.test(line)
			? []
			: [{ value: m[2], isImport: IMPORTING.test(before) }];
	});

const CODE_EXT = new RegExp(`\\.(?:${[...JS_CODE_EXTS, "py"].join("|")})$`);

/** True when the last part of the string `value` is the name of `path`. */
const endsInName = (value, path) => {
	const last = value.replace(CODE_EXT, "").split("/").at(-1);
	return last.toLowerCase() === stemOf(path).toLowerCase();
};

/** How the string `value` of `file` uses the JS file `path`: "sure", "maybe" or
    undefined. */
const jsStringUse = ({ value, isImport }, file, path) => {
	const spec = value.replace(/[?#].*$/, "");
	if (!endsInName(spec, path)) return undefined;
	if (!/^\.{1,2}\//.test(spec))
		return isImport || spec.includes("/") ? "maybe" : undefined;
	const at = posix.join(posix.dirname(file), spec);
	if (!candidatesOf(at).includes(path)) return undefined;
	return isImport ? "sure" : "maybe";
};

const dotted = (path) => path.replace(/\.py$/, "").replaceAll("/", ".");

/** The modules the import statements of a Python `text` name, each `{ dots, name }`
    (`dots`: how many a relative one starts with). */
const pythonImports = (text) => {
	const names = (list) =>
		list
			.replace(/#[^\n]*/g, "")
			.split(/[(),]/)
			.map((part) => part.trim().split(/\s+as\s+/)[0])
			.filter(Boolean);
	const plain = [...text.matchAll(/^[ \t]*import[ \t]+([^\n]+)/gm)].flatMap(
		([, list]) => names(list).map((name) => ({ dots: 0, name })),
	);
	const from = [
		...text.matchAll(
			/^[ \t]*from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]*(\([^)]*\)|[^\n]*)/gm,
		),
	].flatMap(([, dots, module, list]) =>
		[module, ...names(list).map((n) => (module ? `${module}.${n}` : n))]
			.filter(Boolean)
			.map((name) => ({ dots: dots.length, name })),
	);
	return [...plain, ...from];
};

/** How an import statement of `file` uses the Python module at `path`. */
const pythonImportUse = ({ dots, name }, file, path) => {
	if (dots > 0) {
		const folder = posix.join(file, ...Array(dots).fill(".."));
		return posix.join(folder, name.replaceAll(".", "/")) ===
			path.replace(/\.py$/, "")
			? "sure"
			: undefined;
	}
	if (!`.${dotted(path)}`.endsWith(`.${name}`)) return undefined;
	return name.includes(".") ? "sure" : "maybe";
};

/** How a string of any file uses the Python module at `path`: its dotted name (a plugin,
    an entry point) or its path. */
const pythonStringUse = ({ value }, path) => {
	const name = value.split(":")[0];
	const isDotted =
		name.includes(".") && `.${dotted(path)}`.endsWith(`.${name}`);
	const isPath = name.endsWith(".py") && endsInName(name, path);
	return isDotted || isPath ? "maybe" : undefined;
};

const usesIn = (text, file, { path, python }) =>
	python
		? [
				...(extOf(file) === "py" ? pythonImports(text) : []).map((use) =>
					pythonImportUse(use, file, path),
				),
				...quotedIn(text).map((quoted) => pythonStringUse(quoted, path)),
			]
		: quotedIn(text).map((quoted) => jsStringUse(quoted, file, path));

/** git grep's output at `rev`, "" when nothing matches; a failure throws. */
const grep = (top, args) => {
	try {
		return execFileSync(
			"git",
			["grep", "-I", "-z", "--no-color", "--no-line-number", ...args],
			{
				cwd: top,
				encoding: "utf-8",
				stdio: ["ignore", "pipe", "pipe"],
				maxBuffer: 64 * 1024 * 1024,
			},
		);
	} catch (error) {
		if (error.status === 1 && !error.stderr) return "";
		const why = String(error.stderr || error.message).split("\n")[0];
		throw new Error(`git grep failed: ${why}`);
	}
};

/** Texts that only tell about a file. */
const PROSE = [":(exclude)*.md", ":(exclude)*.snap", ":(exclude).odin"];

/** The files at `rev` that name `path`, each `{ file, isSure }`. */
const namingFiles = ({ top, trees }, rev, target) => {
	const words = ["-l", "-i", "-F", "-e", stemOf(target.path), rev];
	return grep(top, [...words, "--", ".", ...PROSE])
		.split("\0")
		.filter(Boolean)
		.map((entry) => entry.slice(rev.length + 1))
		.flatMap((file) => {
			const uses = usesIn(trees.textAt(rev, file), file, target);
			if (!uses.some(Boolean)) return [];
			return [{ file, isSure: uses.includes("sure") }];
		});
};

const JS_LOADER =
	/(?:import\.meta\.glob\w*|(require\.context)|(?<![\w$.])(?:import|require))\s*(?:<[^()]*>)?\(\s*(?:\/\*.*?\*\/\s*)*/g;

/** True when `path` may start with `start`, the plain start of a pattern in `file`. */
const mayStart = (start, file, path) => {
	if (start.startsWith("/")) return `/${path}`.includes(start);
	if (!start.startsWith(".")) return true;
	const from = posix.join(posix.dirname(file), start).replace(/^\.\/?/, "");
	return path.startsWith(from);
};

/** True when the pattern `text` that `file` loads by may match `path`: unless it is plain
    text (`isFolder`: a whole folder), or starts or ends with something else. */
const mayMatch = (text, { file, path, isFolder }) => {
	const start = text.split(/\$\{|\*/)[0];
	const end = /\.\w+$/.exec(text)?.[0] ?? "";
	const isLoaded = isFolder || (start !== text && path.endsWith(end));
	return isLoaded && mayStart(start, file, path);
};

/** True when a line of `file` loads modules by a pattern, or by a name worked out while
    it runs, that `path` may match. */
const loadsByPattern = (line, file, path) =>
	!COMMENT_LINE.test(line) &&
	[...line.matchAll(JS_LOADER)].some((call) => {
		const rest = line.slice(call.index + call[0].length);
		const literal = /^(["'`])([^"'`]*)/.exec(rest);
		if (literal === null) return rest !== "" && !rest.startsWith(")");
		const isFolder = call[1] !== undefined;
		return mayMatch(literal[2], { file, path, isFolder });
	});

const JS_LOADERS =
	"import\\.meta\\.glob|require\\.context|(^|[^A-Za-z0-9_$.])(import|require)\\([[:space:]]*[^\"'[:space:])]";
const PYTHON_LOADERS =
	"import_module\\([[:space:]]*[^\"'[:space:]]|__import__\\(|(walk_packages|iter_modules)\\(";
const JS_FILES = [...JS_CODE_EXTS, "vue", "svelte", "astro"].map(
	(ext) => `*.${ext}`,
);

/** The files at `rev` that load modules nobody can name from their text. */
const loadingFiles = ({ top }, rev, { path, python }) => {
	const pattern = python ? PYTHON_LOADERS : JS_LOADERS;
	const files = python ? ["*.py"] : JS_FILES;
	return grep(top, ["-E", "-e", pattern, rev, "--", ...files])
		.split("\n")
		.filter(Boolean)
		.flatMap((entry) => {
			const [at, line = ""] = entry.split("\0");
			const file = at.slice(rev.length + 1);
			const isUse =
				!isGenerated(file) && (python || loadsByPattern(line, file, path));
			return isUse ? [{ file, isSure: false }] : [];
		});
};

const isRunnerSetup = (file) =>
	/^(vitest|jest|playwright|cypress)\.[\w.-]+$/.test(basename(file));

/** True for a user of a helper that runs in tests only. */
const isTestUser = (file) =>
	isPythonTestSupport(file) ||
	(isTestTree(file) && !IN_SRC.test(file)) ||
	isRunnerSetup(file);

const isStory = (file) => /\.stories\.\w+$/.test(file);

/** Who uses `path` at `rev`: `{ production?, unsure?, isTested }`, the first two the file
    that production code is, or may be. A helper's own users count as its. */
const usersAt = (context, rev, target, seen = new Set()) => {
	seen.add(target.path);
	const users = [
		...namingFiles(context, rev, target),
		...loadingFiles(context, rev, target),
	].filter(({ file }) => !seen.has(file));
	const found = { isTested: users.some(({ file }) => isTestUser(file)) };
	for (const user of users.filter(({ file }) => !isTestUser(file))) {
		const next = codeUser(context, rev, { user, target, seen });
		found.production ??= next.production;
		found.unsure ??= next.unsure;
	}
	return found;
};

/** What a user that is no test says: `{ production? , unsure? }`. */
const codeUser = (context, rev, { user, target, seen }) => {
	const { file, isSure } = user;
	if (!isSure || isStory(file)) return { unsure: file };
	const isHelper = isSrcCode(file, target.python) && isNamedSupport(file);
	if (!isHelper) return { production: file };
	const through = usersAt(context, rev, { ...target, path: file }, seen);
	return isFolderFile(file)
		? { ...through, unsure: through.unsure ?? file }
		: through;
};

/** The first thing that keeps `path` from being surely test support, or undefined. */
const doubtOf = (path, trees, [base, commit]) => {
	if (!isNamedSupport(path)) return "its name does not say so";
	if (!trees.baseFiles.includes(path))
		return "the slice adds it, so the base does not show who uses it";
	if (isFolderFile(path)) return "it is imported by the name of its folder";
	const unsure = [base, commit].find((at) => at.unsure !== undefined);
	if (unsure) return `${unsure.unsure} at ${unsure.where} may use it`;
	return commit.isTested ? undefined : "no test on the commit imports it";
};

/** Why `--support` may not overlay `path` (from the top folder `top`), a changed file
    isSrcCode takes, or undefined when it may (see the header). `trees` is the re-proof's
    (import-red.mjs's), `isNamed` tells whether the slice's contract names the file. */
export const srcSupportProblem = (path, { top, trees, python, isNamed }) => {
	const users = [
		["the base", trees.base],
		["the commit", trees.commit],
	].map(([where, rev]) => ({
		where,
		...usersAt({ top, trees }, rev, { path, python }),
	}));
	const used = users.find((at) => at.production !== undefined);
	if (used)
		return `production code at ${used.where} uses it (${used.production}), so it is never overlaid`;
	const doubt = doubtOf(path, trees, users);
	if (doubt === undefined || isNamed(path)) return undefined;
	return `cannot tell that this file in src is only test support (${doubt}); if it is, name it under its behavior in the slice's contract: "  - Test support: \`${path}\`"`;
};
