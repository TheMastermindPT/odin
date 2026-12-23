// shell-need.mjs: whether a command can only run in a shell. Odin starts one program with a
// list of words and never a shell, so `npm run lint && npm test` would run only
// `npm run lint`, with `&&`, `npm` and `test` as extra words for it: a pass would prove a
// suite whose tests never ran. Such a command is refused, never cut or guessed.
//
//   lineProblem   a line as typed (`odin init --suite`): quotes still tell syntax from text
//   wordsProblem  a list of words (`suite.command`, `mutation.command`, the command of
//                 `odin queue`), where the quotes are gone, so it judges by shape:
//                 - a word with a blank was quoted: plain text for a program
//                 - the word after a shell's own `-c` (`/c`, `-Command`) is that shell's
//                 - a lone `|`, `&` or `>` inside a word is text (a pattern, a URL), and
//                   `&&`, `||` and `;` are too beside quotes or parentheses (code)
//   lostBackslash a line as typed whose backslash a shell would drop, as in an unquoted
//                 Windows path: `.venv\Scripts\python.exe` would become
//                 `.venvScriptspython.exe`
//
// Each returns what is wrong and what to do instead, or null.

const HOW =
	"Odin starts one program and no shell, so only the first part would run: put the whole command in one script (a package.json script, a script file) and give the command that runs it, like `npm run check`";

/** `found` (the syntax only, never the whole word) as a reason. */
const needs = (found) => `needs a shell (it holds \`${found}\`). ${HOW}`;

// A `$` that a shell expands, and a command in backticks.
const EXPANSION = /`|\$[\w{(@*?]/;
const ASSIGNMENT = /^[A-Za-z_]\w*=/;

// In a typed line: an escaped character or a quoted run, then the syntax left without them.
const LITERAL = /\\[\s\S]|'[^']*'|"(?:\\[\s\S]|[^"\\])*"/g;
const LINE_SYNTAX = new RegExp(`&&|\\|\\||[;&|<>()]|${EXPANSION.source}`);

/** Why the typed `line` (its quotes closed) needs a shell, or null. */
export const lineProblem = (line) => {
	const bare = line.trim().replace(LITERAL, "Q");
	const found = ASSIGNMENT.exec(bare) ?? LINE_SYNTAX.exec(bare);
	return found === null
		? null
		: `${needs(found[0])}. A character meant as plain text goes in single quotes`;
};

// What a backslash outside quotes may escape in a typed line: a quote, a backslash and the
// shell's own syntax. Before anything else it is a path's separator.
const ESCAPABLE = /['"\\&|;<>()$`]/;

/** The indexes in `line` of the backslashes that would be lost. */
const lostAt = (line) =>
	[...line.matchAll(LITERAL)].flatMap(({ 0: text, index }) => {
		const opensWord = index === 0 || /\s/.test(line[index - 1]);
		if (text === "\\\\" && opensWord) return [index, index + 1];
		if (/^"\\\\\w/.test(text)) return [index + 1, index + 2];
		return text[0] === "\\" && !ESCAPABLE.test(text[1]) ? [index] : [];
	});

/** Why the typed `line` would lose a backslash, with the form that works, or null. */
export const lostBackslash = (line) => {
	const lost = new Set(lostAt(line));
	if (lost.size === 0) return null;
	const slashed = line
		.split("")
		.map((c, i) => (lost.has(i) ? "/" : c))
		.join("");
	const example = /\/\s/.test(slashed) ? "" : `, like ${slashed}`;
	return `a shell drops this backslash: put the word in single quotes, or write a path with /${example}`;
};

const SHELL =
	/(?:^|[\\/])(?:sh|bash|dash|zsh|ksh|fish|cmd|pwsh|powershell)(?:\.exe)?$/i;
const SHELL_TEXT = /^(?:-\w*c|-command|\/c)$/i;

/** True when `words[at]` is the text a shell in `words` is told to run. */
const isShellText = (words, at) =>
	SHELL_TEXT.test(words[at - 1] ?? "") &&
	words.slice(0, at - 1).some((word) => SHELL.test(word));

// A redirect that opens a word, then what joins two commands. A `>` inside a word is text:
// it leaves no command out, and a program may want it (`pytest>=8`).
const REDIRECT = /^(?:\d*|&)[<>]+/;
const JOIN = /&&|\|\||;|^[&|]|[&|]$/;
const CODE = /['"()]/;
// `<rootDir>` and the like: a tool's own placeholder.
const PLACEHOLDER = /<[\w-]+>/g;

/** The shell syntax in one word, or null. */
const syntaxOf = (word) => {
	if (/\s/.test(word)) return null;
	const text = word.replace(PLACEHOLDER, "_");
	const found =
		EXPANSION.exec(text) ??
		REDIRECT.exec(text) ??
		(CODE.test(text) ? null : JOIN.exec(text));
	return found?.[0] ?? null;
};

/** The first of `words` that needs a shell, `{ at, problem }`, or null. */
export const wordsProblem = (words) => {
	const assigned = ASSIGNMENT.exec(words[0] ?? "");
	if (assigned !== null) return { at: 0, problem: needs(assigned[0]) };
	for (const [at, word] of words.entries()) {
		const found = isShellText(words, at) ? null : syntaxOf(word);
		if (found !== null) return { at, problem: needs(found) };
	}
	return null;
};
