// skills/_shared/keyword-red.mjs — whether a Python `TypeError: <qualname>() got an
// unexpected keyword argument '<keyword>'` that stopped a test module loading at the base
// is the slice's red (odin#56): a test that passes a keyword the slice adds (a new
// dataclass or NamedTuple field, a new parameter) cannot load before the slice exists.
// It is red only when a file the slice changes declares the keyword as a field or a
// parameter of that class or function, and the same file at the base does not. A word
// in a comment, a docstring or a body never counts, so anything unclear stays broken
// (degrade-distinguishes-broken).

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The constructors whose error names the class (`Facts.__init__`, `P.__new__`).
const CONSTRUCTORS = new Set(["__init__", "__new__"]);
const NAME = /^\w+$/;

/** What a keyword error's qualified name calls: `{ keyword, owner, kind }` with `kind`
    `class` (a constructor) or `def`, and `within` (the enclosing class) for a method;
    undefined when the name holds no class or function (a bare `__init__`, older
    Python). `build.<locals>.Facts.__init__` is class `Facts`. */
export const keywordOwner = (qualname, keyword) => {
	const parts = qualname.split(".");
	return CONSTRUCTORS.has(parts.at(-1))
		? classOwner(parts.at(-2), keyword)
		: functionOwner(parts.at(-1), parts.at(-2), keyword);
};

/** A plain name (letters, digits, `_`), never a `<locals>` marker. */
const isName = (part) => part !== undefined && NAME.test(part);

const classOwner = (owner, keyword) =>
	isName(owner) ? { keyword, owner, kind: "class" } : undefined;

const functionOwner = (owner, parent, keyword) => {
	if (!isName(owner) || owner.startsWith("__")) return undefined;
	return isName(parent)
		? { keyword, owner, kind: "def", within: parent }
		: { keyword, owner, kind: "def" };
};

const indentOf = (line) => line.length - line.trimStart().length;
const isBlank = (line) =>
	line.trim() === "" || line.trimStart().startsWith("#");

/** The index of the line that ends the header starting at `at`: the first line where
    the brackets opened since `at` are closed and the code (comment cut) ends in `:`. */
const headerEnd = (lines, at) => {
	let depth = 0;
	for (let i = at; i < lines.length; i++) {
		const code = lines[i].replace(/#.*$/, "");
		for (const ch of code) {
			if ("([{".includes(ch)) depth++;
			else if (")]}".includes(ch)) depth--;
		}
		if (depth <= 0 && code.trimEnd().endsWith(":")) return i;
	}
	return lines.length - 1;
};

/** True while `line` still belongs to the body of a header indented `indent`. */
const inBody = (line, indent) => isBlank(line) || indentOf(line) > indent;

/** Each `class <name>` (kind `class`) or `def <name>` (kind `def`) in `range` (lines
    `bodyFrom` to `bodyTo`, all by default): `{ header, bodyFrom, bodyTo }`, the header
    its text up to the closing `:` and the body its lines below, up to the next code
    line indented no deeper than the header. */
const blocksOf = (lines, kind, name, range = wholeOf(lines)) => {
	const { bodyFrom: from, bodyTo: to } = range;
	const keyword = kind === "class" ? "class" : "(?:async[ \\t]+)?def";
	const re = new RegExp(
		`^([ \\t]*)${keyword}[ \\t]+${escapeRegExp(name)}(?![\\w])`,
	);
	const blocks = [];
	for (let at = from; at < to; at++) {
		const found = re.exec(lines[at]);
		if (!found) continue;
		const end = headerEnd(lines, at);
		let stop = end + 1;
		while (stop < to && inBody(lines[stop], found[1].length)) stop++;
		blocks.push({
			header: lines.slice(at, end + 1).join("\n"),
			bodyFrom: end + 1,
			bodyTo: stop,
		});
	}
	return blocks;
};

/** All of `lines`, as a block range. */
const wholeOf = (lines) => ({ bodyFrom: 0, bodyTo: lines.length });

/** True when a def header declares `keyword` as a parameter. */
const declaresParam = (header, keyword) =>
	new RegExp(
		`[(,*][ \\t\\n]*${escapeRegExp(keyword)}[ \\t\\n]*(?:[:=,)]|$)`,
	).test(header.slice(header.indexOf("(")));

/** True when the class block declares `keyword`: a field line (`b: int`, `b = 0`) at
    the body's own indent, or a parameter of its `__init__` or `__new__`. */
const classDeclares = (lines, block, keyword) =>
	hasField(lines.slice(block.bodyFrom, block.bodyTo), keyword) ||
	[...CONSTRUCTORS].some((ctor) =>
		blocksOf(lines, "def", ctor, block).some((b) =>
			declaresParam(b.header, keyword),
		),
	);

/** True when a class body holds a field line for `keyword` at its own indent. */
const hasField = (body, keyword) => {
	const code = body.filter((line) => !isBlank(line));
	if (code.length === 0) return false;
	const level = indentOf(code[0]);
	const field = new RegExp(`^${escapeRegExp(keyword)}[ \\t]*(?::|=(?!=))`);
	return code.some(
		(line) => indentOf(line) === level && field.test(line.trimStart()),
	);
};

/** True when `text` declares `keyword` on the error's class or function (a method only
    inside its enclosing class, when the name gives one). */
const declares = (text, { keyword, owner, kind, within }) => {
	const lines = text.split(/\r?\n/);
	if (kind === "class") {
		return blocksOf(lines, "class", owner).some((block) =>
			classDeclares(lines, block, keyword),
		);
	}
	const ranges =
		within === undefined ? [wholeOf(lines)] : blocksOf(lines, "class", within);
	return ranges.some((range) =>
		blocksOf(lines, "def", owner, range).some((b) =>
			declaresParam(b.header, keyword),
		),
	);
};

/** The commit file matching `accept` where the slice adds `error`'s keyword to its
    class or function: the file declares it at the commit and, when it exists at the
    base, not there. Only the files the slice changes (`trees.changedFiles`, when
    given) and keeps at the commit (a file it deletes has no text there) can qualify. */
export const addedKeywordFileIn = (trees, error, accept) => {
	const atBase = new Set(trees.baseFiles);
	const atCommit = new Set(trees.commitFiles);
	return (trees.changedFiles ?? trees.commitFiles)
		.filter(
			(file) => atCommit.has(file) && file.endsWith(".py") && accept(file),
		)
		.find(
			(file) =>
				declares(trees.textAt(trees.commit, file), error) &&
				!(atBase.has(file) && declares(trees.textAt(trees.base, file), error)),
		);
};
