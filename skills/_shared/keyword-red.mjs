// skills/_shared/keyword-red.mjs — whether a Python `TypeError: <qualname>() got an
// unexpected keyword argument '<keyword>'` that stopped a test module loading at the base
// is the slice's red (odin#56): a test that passes a keyword the slice adds (a new
// dataclass or NamedTuple field, a new parameter) cannot load before the slice exists.
// It is red only when a file the slice changes declares the keyword as a field or a
// parameter of that class or function, and the same file at the base does not. Strings
// and comments are blanked before reading, only the callable's own scope counts, and a
// word in a body or a default value never counts, so anything unclear stays broken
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
	const nested = parts.includes("<locals>") ? { nested: true } : {};
	const found = CONSTRUCTORS.has(parts.at(-1))
		? classOwner(parts.at(-2), keyword)
		: functionOwner(parts.at(-1), parts.at(-2), keyword);
	return found && { ...found, ...nested };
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

/** The end of the string literal opening at `at` (its quote, tripled or not): the
    index just past its closing quote, or the text's end. A one-quote string also ends
    at a newline. A backslash escapes the next character. */
const stringEnd = (text, at) => {
	const quote = text[at];
	const triple = text.startsWith(quote.repeat(3), at);
	const close = triple ? quote.repeat(3) : quote;
	let i = at + close.length;
	while (i < text.length) {
		if (text[i] === "\\") i += 2;
		else if (text.startsWith(close, i)) return i + close.length;
		else if (!triple && text[i] === "\n") return i;
		else i++;
	}
	return text.length;
};

/** The index where the comment or string at `at` ends, or undefined when `at` starts
    neither. */
const skipEnd = (text, at) => {
	if (text[at] === "#") {
		const newline = text.indexOf("\n", at);
		return newline < 0 ? text.length : newline;
	}
	return text[at] === '"' || text[at] === "'" ? stringEnd(text, at) : undefined;
};

/** `text` with every comment and string literal (docstrings included) blanked to
    spaces, newlines kept, so only code is left at its own place. */
const codeOnly = (text) => {
	let out = "";
	let i = 0;
	while (i < text.length) {
		const end = skipEnd(text, i);
		if (end === undefined) {
			out += text[i];
			i++;
		} else {
			out += text.slice(i, end).replace(/[^\n]/g, " ");
			i = end;
		}
	}
	return out;
};

const indentOf = (line) => line.length - line.trimStart().length;
const isBlank = (line) => line.trim() === "";

/** How a character moves the bracket depth: +1 opens, -1 closes, 0 otherwise. */
const depthStep = (ch) =>
	"([{".includes(ch) ? 1 : ")]}".includes(ch) ? -1 : 0;

/** Where the header starting on line `at` ends: `{ line, col }` of the first `:`
    outside brackets, or undefined when there is none. */
const headerEnd = (lines, at) => {
	let depth = 0;
	for (let line = at; line < lines.length; line++) {
		for (let col = 0; col < lines[line].length; col++) {
			const ch = lines[line][col];
			if (ch === ":" && depth === 0) return { line, col };
			depth += depthStep(ch);
		}
	}
	return undefined;
};

/** True while `line` still belongs to the body of a header indented `indent`. */
const inBody = (line, indent) => isBlank(line) || indentOf(line) > indent;

/** The block whose header starts on line `at` (indented `indent`) and ends at `end`:
    `{ header, inline, bodyFrom, bodyTo, level }`, `inline` the code after the header's
    `:` on its line, the body the lines below up to the next code line indented no
    deeper than the header, `level` the indent of the body's code lines. */
const blockAt = (lines, { at, indent, end, to }) => {
	const inline = lines[end.line].slice(end.col + 1);
	let stop = end.line + 1;
	if (isBlank(inline)) {
		while (stop < to && inBody(lines[stop], indent)) stop++;
	}
	const first = lines.slice(end.line + 1, stop).find((line) => !isBlank(line));
	return {
		header: [
			...lines.slice(at, end.line),
			lines[end.line].slice(0, end.col),
		].join("\n"),
		inline,
		bodyFrom: end.line + 1,
		bodyTo: stop,
		level: first === undefined ? undefined : indentOf(first),
	};
};

/** Each `class <name>` (kind `class`) or `def <name>` (kind `def`) whose header starts
    in `range` (lines `bodyFrom` to `bodyTo`, all by default) at indent `indent` (any
    when undefined). */
const blocksOf = (
	lines,
	kind,
	name,
	{ range = wholeOf(lines), indent } = {},
) => {
	const keyword = kind === "class" ? "class" : "(?:async[ \\t]+)?def";
	const re = new RegExp(
		`^([ \\t]*)${keyword}[ \\t]+${escapeRegExp(name)}(?![\\w])`,
	);
	const blocks = [];
	for (let at = range.bodyFrom; at < range.bodyTo; at++) {
		const found = re.exec(lines[at]);
		const end = found && headerEnd(lines, at);
		if (!end) continue;
		if (indent !== undefined && found[1].length !== indent) continue;
		blocks.push(
			blockAt(lines, { at, indent: found[1].length, end, to: range.bodyTo }),
		);
	}
	return blocks;
};

/** All of `lines`, as a block range. */
const wholeOf = (lines) => ({ bodyFrom: 0, bodyTo: lines.length });

/** The index of the bracket closing the one at `open`, or the text's end. */
const closingOf = (text, open) => {
	let depth = 0;
	for (let i = open; i < text.length; i++) {
		depth += depthStep(text[i]);
		if (depth === 0) return i;
	}
	return text.length;
};

/** `text` split at its commas outside brackets. */
const topLevelParts = (text) => {
	const parts = [];
	let depth = 0;
	let from = 0;
	[...text].forEach((ch, i) => {
		depth += depthStep(ch);
		if (depth === 0 && ch === ",") {
			parts.push(text.slice(from, i));
			from = i + 1;
		}
	});
	parts.push(text.slice(from));
	return parts;
};

/** The parameter names of a def header: each part of its parameter list between
    top-level commas, `*` and `**` cut (a bare `*` or `/` names nothing). */
const paramsOf = (header) => {
	const open = header.indexOf("(");
	if (open < 0) return [];
	return topLevelParts(header.slice(open + 1, closingOf(header, open))).map(
		(part) =>
			part
				.trim()
				.replace(/^\*{1,2}/, "")
				.match(/^\w+/)?.[0],
	);
};

const declaresParam = (header, keyword) => paramsOf(header).includes(keyword);

/** True when the class block declares `keyword`: a field (`b: int`, `b = 0`) among its
    own statements, or a parameter of its own `__init__` or `__new__`. */
const classDeclares = (lines, block, keyword) =>
	hasField(statementsOf(lines, block), keyword) ||
	[...CONSTRUCTORS].some((ctor) =>
		blocksOf(lines, "def", ctor, { range: block, indent: block.level }).some(
			(b) => declaresParam(b.header, keyword),
		),
	);

/** The class block's own statements: those after its header's `:` on the same line,
    and its body lines at the body's own indent, each split at `;`. */
const statementsOf = (lines, block) =>
	[
		block.inline,
		...lines
			.slice(block.bodyFrom, block.bodyTo)
			.filter((line) => !isBlank(line) && indentOf(line) === block.level),
	].flatMap((line) => line.split(";").map((part) => part.trim()));

/** True when a statement declares `keyword` as a field. */
const hasField = (statements, keyword) => {
	const field = new RegExp(`^${escapeRegExp(keyword)}[ \\t]*(?::|=(?!=))`);
	return statements.some((statement) => field.test(statement));
};

/** True when `text` declares `keyword` on the error's class or function: a top-level
    one (any depth when the name holds `<locals>`), or a method of its enclosing
    class. */
const declares = (text, { keyword, owner, kind, within, nested }) => {
	const lines = codeOnly(text).split(/\r?\n/);
	const topIndent = nested ? undefined : 0;
	if (kind === "class") {
		return blocksOf(lines, "class", owner, { indent: topIndent }).some(
			(block) => classDeclares(lines, block, keyword),
		);
	}
	const scopes =
		within === undefined
			? [{ range: wholeOf(lines), indent: topIndent }]
			: blocksOf(lines, "class", within).map((block) => ({
					range: block,
					indent: block.level,
				}));
	return scopes.some((scope) =>
		blocksOf(lines, "def", owner, scope).some((b) =>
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
