// test-tables.mjs: whether the table a test is run over is written out where it stands.
// A name in it (a variable, a spread, a call) holds rows the test's own text does not show,
// so a reader comparing that text cannot tell whether they changed (changed-tests.mjs),
// unless the parser finds in the same file how many there are (facts/js-rows.mjs,
// odin_facts.py Rows). When in doubt a table is not literal.
//
// Importable (pure): IN_TABLE, IN_BLOCK, isLiteralJsTable, isLiteralPythonMarks.

/** Why a test's text does not show all it runs over. */
export const IN_TABLE =
	"its table is not written out in place, nor in plain constants of its file";
export const IN_BLOCK = "it is made inside a loop or another block";

// A string or comment, whose words name nothing; a template literal only without a `${`.
const JS_TEXT =
	/(['"])(?:\\.|(?!\1)[^\\\n])*\1|`(?:\\.|\$(?!\{)|[^\\`$])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const JS_HOLE = /\$\{([^}]*)\}/g;
// A name that is no property key and no part of a longer path (a spread's name counts).
const JS_NAME = /(?<![\w$])(?<!(?<!\.\.)\.)[A-Za-z_$][\w$]*(?![\w$])(?!\s*:)/g;
const JS_WORDS = new Set([
	"true",
	"false",
	"null",
	"undefined",
	"NaN",
	"Infinity",
	"as",
	"const",
]);

/** True when a JS/TS table (`([…])`, or a tagged template with its backticks) names
    nothing. */
export const isLiteralJsTable = (table) => {
	const code = table.startsWith("`")
		? [...table.matchAll(JS_HOLE)].map((m) => m[1]).join(" ; ")
		: table;
	const names = code.replace(JS_TEXT, " ").match(JS_NAME) ?? [];
	return names.every((name) => JS_WORDS.has(name));
};

const PY_TEXT = /("""|''')[\s\S]*?\1|(['"])(?:\\.|(?!\2)[^\\\n])*\2|#[^\n]*/g;
// `@cases` or `pytestmark = cases` (or in its list): a mark held in a variable.
const PY_HELD_MARK =
	/^[ \t]*@(?!(?:staticmethod|classmethod|pytest|mark)\b)[\w.]+[ \t]*$|^[ \t]*pytestmark[ \t]*=(?:[^\n]*[[,])?\s*(?!(?:pytest|mark)\b)[A-Za-z_][\w.]*\s*(?:[,\]]|$)/m;
// A name that is no keyword argument, no part of a longer path and no pytest mark.
const PY_NAME =
	/(?<![\w.])(?!(?:pytest|mark)\.)[A-Za-z_]\w*(?!\w)(?!\s*=(?!=))/g;
const PY_WORDS = new Set(["True", "False", "None"]);

/** The arguments of the call whose `(` is at `open` of `code`. */
const argumentsAt = (code, open) => {
	let depth = 0;
	for (let i = open; i < code.length; i++) {
		if (code[i] === "(") depth++;
		if (code[i] === ")") depth--;
		if (depth === 0) return code.slice(open + 1, i);
	}
	return code.slice(open + 1);
};

/** True when Python `marks` (decorators and `pytestmark` statements) hold no mark by a
    variable's name, and every `parametrize` table in them names nothing. */
export const isLiteralPythonMarks = (marks) => {
	const code = marks.replace(PY_TEXT, "");
	if (PY_HELD_MARK.test(code)) return false;
	return [...code.matchAll(/\bparametrize\s*\(/g)]
		.map((m) => argumentsAt(code, m.index + m[0].length - 1))
		.flatMap((table) => table.match(PY_NAME) ?? [])
		.every((name) => PY_WORDS.has(name));
};
