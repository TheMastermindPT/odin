// shell-word.mjs — the one quoting rule for the call lines odin prints to be pasted
// into a shell: `odin preflight`'s re-proof lines and `odin reprove-red`'s rerun calls.
// The target is a POSIX shell (sh), the shell the Claude Code Bash tool runs, Git Bash
// on Windows included; cmd.exe and PowerShell read these lines differently.
//
// A word made only of characters such a shell reads as written stays bare, so a simple
// line stays readable; any other word, the empty word included, is single-quoted, with
// an embedded `'` written as `'\''` (close the quote, an escaped quote, reopen it).
// Inside single quotes `$`, backticks, `"`, `\`, globs and spaces are all literal.
//
// Importable: shellWord (one word), shellLine (words joined by spaces), shellWords (a
// line shellLine wrote, or a command line a developer typed with single or double
// quotes, read back into its words).

// Characters a POSIX shell never expands, splits on or treats as syntax in a word.
const PLAIN_WORD = /^[\w@%+=:,./{}-]+$/;

/** `word` as one POSIX shell word: bare when it needs no quoting, else single-quoted. */
export const shellWord = (word) =>
	PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/** `words` as one POSIX shell line: each word quoted by shellWord, joined by spaces. */
export const shellLine = (words) => words.map(shellWord).join(" ");

/** The end of the single-quoted run opening at `line[at]`; throws when it never closes. */
const quoteEnd = (line, at) => {
	const end = line.indexOf("'", at + 1);
	if (end === -1) throw new Error(`unterminated quote in: ${line}`);
	return end;
};

// Inside double quotes a backslash escapes only these; before any other character it
// stays as written.
const DOUBLE_ESCAPES = new Set(["$", "`", '"', "\\"]);

/** One character inside a double-quoted run at `line[at]`: its text and the index of
    its last character. Throws on `$` or a backtick, which sh would expand. */
const doubleChar = (line, at) => {
	const c = line[at];
	if (c === "$" || c === "`")
		throw new Error(
			`${c} inside double quotes would be expanded by a shell; use single quotes for a literal ${c}: ${line}`,
		);
	if (c === "\\" && DOUBLE_ESCAPES.has(line[at + 1]))
		return { text: line[at + 1], last: at + 1 };
	return { text: c, last: at };
};

/** The text of the double-quoted run opening at `line[at]` and the index of its
    closing quote; throws when it never closes. */
const doubleQuoted = (line, at) => {
	let text = "";
	for (let i = at + 1; i < line.length; i++) {
		if (line[i] === '"') return { text, last: i };
		const read = doubleChar(line, i);
		text += read.text;
		i = read.last;
	}
	throw new Error(`unterminated quote in: ${line}`);
};

/** The word text that starts at `line[at]` (not a blank) and the index of its last
    character: a quoted run, an escaped character or the character itself. */
const piece = (line, at) => {
	const c = line[at];
	if (c === "'") {
		const end = quoteEnd(line, at);
		return { text: line.slice(at + 1, end), last: end };
	}
	if (c === '"') return doubleQuoted(line, at);
	if (c === "\\" && at + 1 < line.length)
		return { text: line[at + 1], last: at + 1 };
	return { text: c, last: at };
};

/** The words a POSIX shell reads from `line`, for the lines shellLine writes and the
    command lines a developer types: blanks split, a single-quoted run is literal, a
    double-quoted run is literal but for a backslash before `$`, a backtick, `"` or
    `\`, and a backslash outside quotes keeps the next character. Throws on a quote left
    open and on `$` or a backtick inside double quotes, which a shell would expand
    (never a guessed split or a guessed expansion). */
export const shellWords = (line) => {
	const words = [];
	let word = null;
	for (let i = 0; i < line.length; i++) {
		if (line[i] === " " || line[i] === "\t") {
			if (word !== null) words.push(word);
			word = null;
			continue;
		}
		const read = piece(line, i);
		word = (word ?? "") + read.text;
		i = read.last;
	}
	if (word !== null) words.push(word);
	return words;
};
