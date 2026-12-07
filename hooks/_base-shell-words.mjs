// _base-shell-words.mjs: the flat shell reading the secret-read guard had at v0.2.0,
// kept as it was, for the masked-base invariant in _secret-read-targets.mjs. Pure
// string work: no file system.
//
// The words of a command split on whitespace and the shell operators outside
// quotes, with their quotes removed; no comments, no heredocs, no escapes, no
// backtick split, and an unclosed quote runs to the end. Each word records whether a
// directory change (`cd`, `pushd`, `Set-Location`, ...) came before it in command
// position. Its vocabulary (operators, command prefixes, directory changes) is the
// one the heredoc-aware reader uses too, so the two never drift apart.
// baseShellWordsAt is the same reading with each word's start offset too, so the
// masked-base invariant can keep every word v0.2.0 finds outside a terminated sink
// body, whatever blanking that body does to the quote state after it.
//
// Importable: baseShellWords, baseShellWordsAt, OPERATORS, COMMAND_STARTS,
// COMMAND_PREFIXES, CWD_CHANGE, QUOTES, SPACE.

// Shell operators split words outside quotes: `;`, `|`, `||`, `&&`, `&`, `(`, `)`, `<`,
// `>`, `>>`, `2>` (its `2` is a harmless word) and line breaks.
export const OPERATORS = new Set([
	";",
	"|",
	"&",
	"(",
	")",
	"<",
	">",
	"\n",
	"\r",
]);
// The operators after which the next word is a command name.
export const COMMAND_STARTS = new Set([";", "|", "&", "(", "\n", "\r"]);
// The words after which the next word is still a command name.
export const COMMAND_PREFIXES = new Set([
	"if",
	"then",
	"else",
	"elif",
	"do",
	"while",
	"until",
	"{",
	"!",
	"time",
	"exec",
	"command",
]);
// A command that changes the shell's folder (PowerShell's in any case).
export const CWD_CHANGE =
	/^(?:cd|pushd|popd|chdir|set-location|sl|push-location|pop-location)$/i;
export const QUOTES = new Set(["'", '"']);
export const SPACE = /\s/;

/** Ends the word being read in `state` ({ words, word, start, quote, atCommand,
    moved }), if there is one: each word records whether a directory change came
    before it, and the offset in the command where it starts. */
const endWord = (state) => {
	if (state.word === null) return;
	state.words.push({
		word: state.word,
		moved: state.moved,
		start: state.start,
	});
	if (state.atCommand && CWD_CHANGE.test(state.word)) state.moved = true;
	state.atCommand = state.atCommand && COMMAND_PREFIXES.has(state.word);
	state.word = null;
};

/** Starts a word at the character being read, unless one is open. */
const openWord = (state) => {
	if (state.word !== null) return;
	state.word = "";
	state.start = state.at;
};

/** One character inside quotes: the closing quote ends them, anything else is text. */
const readQuoted = (state, ch) => {
	if (ch === state.quote) state.quote = null;
	else state.word += ch;
};

/** One character outside quotes: a quote opens, a space or operator ends the word. */
const readBare = (state, ch) => {
	if (QUOTES.has(ch)) {
		state.quote = ch;
		openWord(state);
	} else if (SPACE.test(ch) || OPERATORS.has(ch)) {
		endWord(state);
		if (COMMAND_STARTS.has(ch)) state.atCommand = true;
	} else {
		openWord(state);
		state.word += ch;
	}
};

/** The words of a shell command (`{ word, moved, start }`, `start` the offset where
    the word, or its opening quote, begins) with their quotes removed, split on
    whitespace and the shell operators outside quotes. An unclosed quote runs to the
    end. */
export const baseShellWordsAt = (command) => {
	const state = {
		words: [],
		word: null,
		start: 0,
		at: 0,
		quote: null,
		atCommand: true,
		moved: false,
	};
	for (const ch of command) {
		(state.quote === null ? readBare : readQuoted)(state, ch);
		state.at += ch.length;
	}
	endWord(state);
	return state.words;
};

/** The words of a shell command (`{ word, moved }`), as baseShellWordsAt reads them. */
export const baseShellWords = (command) =>
	baseShellWordsAt(command).map(({ word, moved }) => ({ word, moved }));
