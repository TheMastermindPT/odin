// test-titles.mjs — how a test file holds a named test, the one reader slice-preflight.mjs
// and earlier-proofs.mjs share. In a `.py` test file a title is a definition, never a
// string: `def <fn>(` (with `class` lines for `A::fn`), and a behavior's own tests are the
// functions `test_<id>` or `test_<id>_<more>` (D30, D31 of the Python-support design). In
// any other file a title is a whole string literal in any quote style.
//
// Importable (pure): escapeRegExp, isPython, hasTitle, escapedFor, isWrittenTitle, pythonNodeIds, testIds,
// titlesStartingWith, isTitledBy, enclosingClasses, enclosingClassLines, PY_DEF, indentOf,
// pythonDefIds.

export const escapeRegExp = (text) =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export const isPython = (path) => path.toLowerCase().endsWith(".py");

/** True when the line pattern `pattern` matches a line of `source`. */
const hasLine = (source, pattern) => new RegExp(pattern, "m").test(source);

/** True when Python `source` defines `title` (D30): `def` or `async def` of its function,
    at any indent, as a whole name, and a `class` for each class before it (`A::B::fn`).
    A `[…]` case id is dropped first. Strings never count. */
const definesTitle = (source, title) => {
	const names = title.split("[")[0].split("::");
	const fn = escapeRegExp(names.pop());
	return (
		hasLine(
			source,
			String.raw`^[ \t]*(?:async[ \t]+)?def[ \t]+${fn}[ \t]*\(`,
		) &&
		names.every((name) =>
			hasLine(
				source,
				String.raw`^[ \t]*class[ \t]+${escapeRegExp(name)}[ \t]*[(:]`,
			),
		)
	);
};

export const PY_DEF = /^([ \t]*)(?:async[ \t]+)?def[ \t]+(\w+)[ \t]*\(/;
const PY_CLASS = /^([ \t]*)class[ \t]+(\w+)[ \t]*[(:]/;
export const indentOf = (line) =>
	/^[ \t]*/.exec(line)[0].replaceAll("\t", "    ").length;

/** The line indexes of the `class` lines enclosing the `def` at line `at` of `lines`,
    outermost first, or null when it is nested in another function (pytest collects no
    such test). */
export const enclosingClassLines = (lines, at) => {
	const chain = [];
	let bound = indentOf(lines[at]);
	for (let i = at - 1; i >= 0 && bound > 0; i--) {
		const line = lines[i];
		if (!line.trim() || /^[#)]/.test(line.trim())) continue;
		const indent = indentOf(line);
		if (indent >= bound) continue;
		if (PY_DEF.test(line)) return null;
		if (PY_CLASS.test(line)) chain.unshift(i);
		bound = indent;
	}
	return chain;
};

/** The classes enclosing the `def` at line `at` of `lines`, outermost first, or null
    when it is nested in another function (pytest collects no such test). */
export const enclosingClasses = (lines, at) =>
	enclosingClassLines(lines, at)?.map((i) => PY_CLASS.exec(lines[i])[2]) ??
	null;

/** The pytest node ids (after `<path>::`) that a Python test `title` names: a title with
    `::` is already one; a bare function name becomes `Class::…::fn` for each class
    method of that name and `fn` for a module-level one, since pytest cannot collect
    `path::fn` for a method (issue #2). A `[…]` case id
    is kept. The title itself when no definition is found, so the outcome stays its own. */
export const pythonNodeIds = (source, title) => {
	if (title.includes("::")) return [title];
	const [fn, ...cases] = title.split("[");
	const suffix = cases.length ? `[${cases.join("[")}` : "";
	const lines = source.split(/\r?\n/);
	const ids = lines.flatMap((line, i) => {
		const def = PY_DEF.exec(line);
		if (!def || def[2] !== fn) return [];
		const chain = enclosingClasses(lines, i);
		return chain ? [[...chain, fn].join("::") + suffix] : [];
	});
	return ids.length ? [...new Set(ids)] : [title];
};

/** The node id (`Class::…::fn`) of every `def` in Python `source` that pytest could
    collect, the way pythonNodeIds places one: each once, in file order; a `def` nested
    in another function is left out. */
export const pythonDefIds = (source) => {
	const lines = source.split(/\r?\n/);
	const ids = lines.flatMap((line, i) => {
		const def = PY_DEF.exec(line);
		const chain = def ? enclosingClasses(lines, i) : null;
		return chain ? [[...chain, def[2]].join("::")] : [];
	});
	return [...new Set(ids)];
};

/** The test ids a written `title` names in `source` of the file at `path`: its pytest node
    ids in a `.py` file, else the title itself. */
export const testIds = (source, title, path) =>
	isPython(path) ? pythonNodeIds(source, title) : [title];

/** True when `source` holds `title` as a whole string literal in any quote style
    (its own quote escaped), so a shorter title never matches a longer test name. */
const hasQuoted = (source, title) =>
	[
		["'", "\\'"],
		['"', '\\"'],
		["`", "\\`"],
	].some(([quote, escaped]) =>
		source.includes(quote + title.replaceAll(quote, escaped) + quote),
	);

/** `title` as it is written between two `quote`s. */
export const escapedFor = (title, quote) =>
	title.replaceAll("\\", "\\\\").replaceAll(quote, `\\${quote}`);

/** True when a string written `raw` between two `quote`s is `title` as a whole: as the
    title reads, or as it is written. */
export const isWrittenTitle = ({ raw, quote }, title) =>
	raw === escapedFor(title, quote) || raw === title;

/** True when the file at `path` holds the test `title`: a `.py` file by its definitions,
    any other by a quoted title. */
export const hasTitle = (source, title, path) =>
	isPython(path) ? definesTitle(source, title) : hasQuoted(source, title);

/** The Python test functions in `source` named after `id` (D31): `test_<id>` or
    `test_<id>_<more>`, the ID in any case with each `-` read as `_`, so `test_b1_`
    never matches `test_b10_`. */
const functionsNamedFor = (source, id) => {
	const name = escapeRegExp(`test_${id.replaceAll("-", "_")}`);
	const defined = new RegExp(
		String.raw`^[ \t]*(?:async[ \t]+)?def[ \t]+(${name}(?:_\w*)?)[ \t]*\(`,
		"gim",
	);
	return [...source.matchAll(defined)].map((m) => m[1]);
};

/** True when the title `title` of a test in the file at `path` is named by the behavior
    `id` (titlesStartingWith's rule, for one title). */
export const isTitledBy = (title, id, path) =>
	isPython(path)
		? functionsNamedFor(`def ${title.split("::").at(-1).split("[")[0]}(`, id)
				.length > 0
		: title.startsWith(`${id}:`);

/** Every test title in `source` that starts with `<id>:` (`'B3: rejects …'`), as written;
    in a `.py` file, the functions named after the ID instead. A title runs to the next
    unescaped quote of its own kind, so it may hold the other quote characters
    (`"B1: the run's line"`; issue draft 20261122-185409-54f3bade). */
export const titlesStartingWith = (source, id, path) => {
	if (isPython(path)) return functionsNamedFor(source, id);
	const quoted = new RegExp(
		`(['"\`])(${escapeRegExp(id)}:(?:\\\\.|(?!\\1)[^\\\\\\n])*)\\1`,
		"g",
	);
	return [...source.matchAll(quoted)].map((m) => m[2]);
};
