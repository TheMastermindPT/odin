// module-users-python.mjs: how a Python file uses another one, for module-users.mjs: what
// its import statements say, as Python's own `ast` reads them (facts/odin_facts.py), and
// what its strings name. An import by the module's whole path is sure; one that another
// file could answer, a name worked out while it runs, or a string may be one.
//
// Importable: PYTHON (the language module-users.mjs asks).

import { posix } from "node:path";
import { runPythonFacts } from "./facts/python.mjs";
import { findInterpreter } from "./facts/python-find.mjs";
import { quoted, stemOf, withoutDot } from "./module-users-js.mjs";
import { extOf } from "./source-vocab.mjs";

/** Asks the Python that `path` is run with for `sources`; without one it throws why. */
const ask = (sources, { top, facts, path }) => {
	const found = findInterpreter({
		root: top,
		folder: posix.dirname(path).replace(/^\.$/, ""),
		configured: facts.python,
	});
	const { python, args } = found;
	const answer =
		python === undefined
			? found
			: runPythonFacts({ python, args, cwd: top, want: "imports", sources });
	if (answer.files === undefined)
		throw new Error(
			`cannot read who imports ${path}: Odin needs Python for it (${answer.why})`,
		);
	return answer.files;
};

const OWN_END = /(?:(?:^|\/)__init__)?\.py$/;
const isPackage = (path) => stemOf(path) === "__init__";

const moduleOf = (path) => path.replace(OWN_END, "").replaceAll("/", ".");

const endsIn = (module, name) => `.${module}`.endsWith(`.${name}`);

/** True when Python looks for modules in the folder above the module name `name` of
    `target`, as far as the tree tells: the top folder or a `src`, and for a name with a
    package in it any folder that is no package itself. */
const isFromRoot = (name, { target, files }) => {
	const above = moduleOf(target).slice(0, -name.length).replace(/\.$/, "");
	if (above === "" || endsIn(above, "src")) return true;
	const folder = above.replaceAll(".", "/");
	return name.includes(".") && !files.has(`${folder}/__init__.py`);
};

/** True when no other Python file can be the module `name`. */
const isOnlyOne = (name, { target, files }) =>
	![...files].some(
		(file) =>
			file !== target && extOf(file) === "py" && endsIn(moduleOf(file), name),
	);

/** How the absolute module `name` is `at.target`: itself, or for a package's
    `__init__.py`, which Python runs first, a module of it. */
const moduleUse = (name, at) => {
	const parts = name.split(".");
	const starts = parts.map((_, i) => parts.slice(0, i + 1).join("."));
	const found = (isPackage(at.target) ? starts : [name]).filter((start) =>
		endsIn(moduleOf(at.target), start),
	);
	if (found.length === 0) return undefined;
	return found.some((start) => isFromRoot(start, at) && isOnlyOne(start, at))
		? "sure"
		: "maybe";
};

/** How the relative module `name`, `level` folders up from `file`, is `at.target`. */
const relativeUse = ({ level, name }, file, { target }) => {
	const folder = posix.join(file, ...Array(level).fill(".."));
	const path = withoutDot(posix.join(folder, name.replaceAll(".", "/")));
	const own = target.replace(OWN_END, "");
	const isIn = isPackage(target) && path.startsWith(`${own}/`);
	return path === own || isIn ? "sure" : undefined;
};

/** How one import statement or loader call of `file` is of `at.target`. */
const importUse = ({ typing, start, level, names }, file, at) => {
	if (typing) return undefined;
	if (start !== undefined)
		return `.${moduleOf(at.target)}`.includes(`.${start}`)
			? "maybe"
			: undefined;
	const uses = names.map((name) =>
		level > 0 ? relativeUse({ level, name }, file, at) : moduleUse(name, at),
	);
	return uses.includes("sure") ? "sure" : uses.find(Boolean);
};

/** A dotted name or a path that ends in one of `at.names`, in quotes. */
const namedIn = (at) =>
	new RegExp(
		`["'][^"']*[./](${at.names.map(quoted).join("|")})(\\.py)?["':]`,
		"i",
	);

const maybe = ({ line }) => ({ line, isSure: false });

/** The uses of `at.target` in one Python file, each `{ line, isSure }`; `lines` are the
    ones the search found, all there is to tell when Python cannot read the file. */
const usesIn = (read, file, at, lines) => {
	if (read.status !== "ok")
		return lines.filter(({ text }) => /\bimport\b/.test(text)).map(maybe);
	const uses = read.imports.flatMap((use) => {
		const found = importUse(use, file, at);
		return found ? [{ line: use.line, isSure: found === "sure" }] : [];
	});
	const told = new Set(uses.map(({ line }) => line));
	const isNamed = namedIn(at);
	const isString = ({ line, text }) =>
		isNamed.test(text) && !told.has(line) && !/^\s*#/.test(text);
	return [...uses, ...lines.filter(isString).map(maybe)];
};

/** Python as module-users.mjs asks it (see there). */
export const PYTHON = {
	sourceOf: (_file, text) => ({ key: text, text }),
	ask,
	isRead: (file) => extOf(file) === "py",
	patterns: ({ searched }) => {
		const name = `(${searched.map(quoted).join("|")})`;
		return [
			`(^|[^A-Za-z0-9_])(from|import)[^A-Za-z0-9_](.*[^A-Za-z0-9_])?${name}([^A-Za-z0-9_]|$)`,
			// A name on a later line of an import statement.
			`^[[:space:]]*[(]?([A-Za-z0-9_ ]+,[[:space:]]*)*${name}([[:space:]]+as[[:space:]].*|[[:space:]]*([,)#;].*)?)$`,
			`[./]${name}(\\.py)?["':]`,
		];
	},
	loaders: ["import_module|__import__|walk_packages|iter_modules"],
	loaderFiles: ["*.py"],
	usesIn,
	namedIn,
};
