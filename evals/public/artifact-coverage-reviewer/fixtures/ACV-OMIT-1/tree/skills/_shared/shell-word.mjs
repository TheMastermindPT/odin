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
// Importable: shellWord (one word), shellLine (words joined by spaces).

// Characters a POSIX shell never expands, splits on or treats as syntax in a word.
const PLAIN_WORD = /^[\w@%+=:,./{}-]+$/;

/** `word` as one POSIX shell word: bare when it needs no quoting, else single-quoted. */
export const shellWord = (word) =>
	PLAIN_WORD.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;

/** `words` as one POSIX shell line: each word quoted by shellWord, joined by spaces. */
export const shellLine = (words) => words.map(shellWord).join(" ");
