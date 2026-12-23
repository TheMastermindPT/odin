// _secret-read-targets.mjs — what a tool call would read, for the secret-read guard
// (guard-secret-reads.mjs). Pure string work: no file system, no subprocess, so the
// guard's fast path stays cheap.
//
//   Read, Edit, MultiEdit, NotebookEdit   `file_path` / `notebook_path` (a file)
//   Grep                                  `path` (a file) and `glob` (a pattern)
//   Bash, PowerShell                      the words of `command` (shellPaths), each
//                                         marked `moved` when a directory change
//                                         (`cd`, `pushd`, `Set-Location`, …) comes
//                                         before it in command position
//
// Bash only, the masked-base invariant: the words are the UNION of the flat base
// reading the guard had before heredocs were parsed (_base-shell-words.mjs: no
// comments, heredocs or escapes) and the heredoc-aware reading below. The base runs
// on the command with only the terminated sink bodies that had no directory change
// before them blanked out. Blanking a body can change the flat reader's quote state
// after it, so the base also runs on the unblanked command, and each word it finds
// that starts outside every blanked body joins the union too (positional: a word
// the blanked reading has at the same offset keeps that reading's `moved`, so a
// `cd` in sink data still moves nothing). The invariant: every word the v0.2.0
// reader finds outside a terminated sink body is still judged as v0.2.0 judged it
// (by name when plain, by existence when spaced). So the heredoc-aware reading can
// only add words: a misread comment, escape, marker or `moved` state costs at worst
// a false positive. The looser cases are such a sink body literal and a name of code
// (below), both by existence, not by name. An unterminated body is never a sink.
//
// Bash only: a `#` starting a word outside quotes comments out the rest of its line,
// as Bash does, so a `<<` or a quote there opens nothing.
// A backslash escapes the next character outside quotes (so `\ ` keeps a word
// open and `\#` starts no comment), only a backslash or `"` inside double quotes,
// and nothing inside single quotes, as Bash does for a heredoc delimiter.
// Bash's `$'...'` and `$"..."` quotes drop their `$` (so <<$'EOF' ends at EOF), and
// inside `$'...'` a backslash escapes any character (so `\'` closes no quote); its
// value is not decoded, so a delimiter holding one, and every later heredoc of its
// command, is never a sink.
// A `${...}` or `$[...]` expansion is read to its closer, so a `<<` in it opens no
// heredoc; one holding more than a name and plain operators makes every heredoc
// from it on RUN.
// A word right after a redirect operator (`<`, `>`, `>>`, `<>`, `>&`, `<&`, `&>`,
// `&>>`, `>|`, `<<<`) is a redirect target: still a word, but never a command name
// or a directory change, so `>cat python - <<EOF` is owned by python. Only a real,
// unescaped operator character makes `>|`, `>&`, `<&` or `||`: an escaped `\>`,
// `\<` or `\|` is word text, so in `cat \>| bash` the `|` is a pipe.
//
// Bash only: a heredoc body (_heredoc.mjs) is read on its own, line by line, with
// fresh quote state per line, so a quote in it never runs past its line (and so never
// past its end marker). The `moved` state from before it carries in, and in a RUN
// body a `cd` on one line moves the lines after it.
//
//   sink   a body that a top-level, unpiped `cat` or `tee` reads as its stdin (no
//          later stdin redirection, no other fd) and writes out, read up to the
//          end marker bash finds too (with an unquoted marker, a body line ending
//          in a backslash makes it, and every later heredoc of its command, RUN,
//          see _heredoc.mjs): its literal
//          words go to `spaced`, a hit only when that file exists, because a body
//          that is written, not run, cannot open a file. A word the shell would
//          expand (`$`, `*`, `?`, `[`, `{`, a leading `~`) never exists as written,
//          and a word after a directory change cannot be checked on disk, so both
//          stay judged by name (but a name of code, below). Its lines are data: a `#` or `<<` in them hides
//          no word. A `cd` in it is text: it moves nothing, in it or after it.
//   prose  a sink body that is printed, sent by git or gh as a message, or written only
//          to documents (`.md`, `.txt`, ...), in a command holding nothing that could
//          run it (an interpreter, `eval`, `xargs`, `$(`, a path): a mention, never a
//          read, so it adds no word at all, whatever exists and whatever `cd` came first
//   RUN    any other body (an interpreter's code, say), and any heredoc with a
//          compound opener (`{`, `(`, `if`, `while`, `until`, `for`, `case`, `do`,
//          `then`, a backtick) or a backslash-newline continuation anywhere before
//          its body starts, or a `|`, `(` or backtick on the rest of its line
//          (joined across backslash-newlines): judged by name, as
//          the command line is, on the union of its line-by-line words and a flat
//          reading of the whole body (one quote state across its lines, no
//          comments), so neither reading hides a word the other sees. It may run in
//          this shell (`. /dev/stdin`, `source`, `eval`), so a `cd` in it also moves
//          the words after the heredoc (from its operator on, its own line
//          included, since they run after the body) and the bodies of later
//          heredocs on its line (a moved sink body is judged by name but for its
//          names of code, never masked).
//
// A name of code (_code-names.mjs: `runner.env`, `event.key`) is an attribute, not a
// file: it goes to `spaced` too, even after a directory change, so it counts only when a
// file of that name exists in the folder before or after the change. In a sink body that
// is any such name written with no quote; in a program fed to python or node only one
// written as code every time (attributesOf: `(event.key)`, `run.env is None`), so a
// name in quotes, on its own line or after another word (`cat server.key`) is still
// judged by name, and so is every word of a shell body. `process.env` and its like are
// read by existence anywhere.
//
// A heredoc nested in a body is not parsed. In a RUN body its lines are read as
// commands, by name (stricter, never looser); in a sink body they are body words
// like any other (by existence, or by name when expanded or moved). So a wrong sink or
// RUN guess costs a false positive, and a wrong program guess only the names of code in
// it that are not on disk.
// PowerShell here-strings are not parsed (a known gap).
//
// A command substitution runs inside double quotes too (`echo "$(<.env)"`): a word
// holding `$(`, or in Bash a backtick, is also read as the command that starts
// there, in both shells. A sink heredoc body in it is data (a commit message
// written with `git commit -m "$(cat <<'EOF' ...)"`), so its literals add nothing
// there; the whole word was already judged as one spaced word. A single-quoted
// `'$(cat .env)'` is read the same way: a false positive, never a missed read.
//
// A word of the command line carries its `use` (_secret-word-use.mjs) when it is not
// judged by name: "none" (a write target, text, a name), "disk" (it counts when such a
// file is there) or "value" (by name, and so is the value given to a variable). It never leaves the lists, so both readings stay comparable and a
// substitution inside it is still read.
//
// Importable: targetsOf, globSecretKind, maskedSpansOf.

import {
	baseShellWords,
	baseShellWordsAt,
	COMMAND_PREFIXES,
	COMMAND_STARTS,
	CWD_CHANGE,
	OPERATORS,
	QUOTES,
	SPACE,
} from "./_base-shell-words.mjs";
import { attributesOf, isCodeName, isEnvObject } from "./_code-names.mjs";
import {
	couldRun,
	documentsOf,
	fdBefore,
	heredocBodyAt,
	heredocOperatorAt,
	isCodeBody,
	isLiteralWord,
	isSinkBody,
	isSinkCommand,
	joinedLineAt,
	joinsLines,
	markerOf,
	maskSpans,
	pipedOnLine,
	redirectsStdin,
} from "./_heredoc.mjs";
import { isSettled, wordUses } from "./_secret-word-use.mjs";
import { substitutionEnd } from "./_substitution-end.mjs";

const FILE_TOOLS = new Set(["Read", "Edit", "MultiEdit", "NotebookEdit"]);
const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);

// The operators that end a simple command (`||` is checked on its own).
const COMMAND_ENDS = new Set([";", "&", "\n", "\r"]);
// What makes a simple command more than a plain sink: a pipe, a subshell or
// substitution, a backtick.
// Seen anywhere before a heredoc, either opens a subshell or substitution, so the
// heredoc may not be top-level: it is RUN.
const UNSAFE = new Set(["(", "`"]);
// Bash only: a backtick (command substitution) ends a word too, beside the shared
// OPERATORS (_base-shell-words.mjs); in PowerShell it is the escape character.
const BACKTICK = "`";
// Inside double quotes, the characters a Bash backslash escapes in a heredoc
// delimiter (checked against GNU bash 5.2).
const ESCAPED_IN_QUOTES = new Set(["\\", '"']);
// The words that open a compound command. Seen anywhere before a heredoc, one makes
// it RUN: its block may pipe or run the body, and its closer is not matched.
const OPENERS = new Set([
	"{",
	"if",
	"while",
	"until",
	"for",
	"case",
	"do",
	"then",
]);

/** A new simple command: its first non-prefix word, whether it holds a `|`, `(` or
    backtick, the heredocs it holds, its words and its redirect targets. */
const newCommand = () => ({
	name: null,
	unsafe: false,
	heredocs: [],
	words: [],
	redirects: [],
});

/** The reading state over `text`. `bash` turns on backticks and, unless `flat`, the
    shell syntax (heredocs, comments, backslash-newline joins); `moved` is the
    directory-change state carried in from outside. */
const newState = (
	text,
	{ bash = false, flat = false, moved = false } = {},
) => ({
	text,
	index: 0,
	bash,
	syntax: bash && !flat,
	words: [],
	word: null,
	hadQuote: false,
	quote: null,
	ansi: false,
	unsure: false,
	atCommand: true,
	moved,
	dir: null,
	cdNext: false,
	changed: false,
	opened: false,
	command: newCommand(),
	// The command being read: unlike `command.name` it starts anew after `|` and `(`.
	program: null,
	delimiter: null,
	waiting: [],
	masked: [],
	coded: [],
	redirect: false,
	operatorAt: -1,
	start: 0,
	output: false,
	parens: 0,
	ticked: false,
	simple: [newSimple()],
});

/** One simple command as wordUses takes it: its words, the files its `>` write, whether
    a pipe feeds it, whether it stands in a substitution or a group, and whether its words
    follow one that closed. */
const newSimple = ({
	nested = false,
	detached = false,
	piped = false,
} = {}) => ({
	words: [],
	targets: [],
	piped,
	nested,
	detached,
});

/** Records the word just read for wordUses. The target of a `<` is left out: it is
    judged by name. */
const noteUse = (state, item) => {
	const simple = state.simple.at(-1);
	if (state.output) simple.targets.push(item);
	else if (!state.redirect) simple.words.push(item);
	state.output = false;
};

/** An operator that ends a simple command for wordUses; `or`: it is half of a `||`. */
const splitSimple = (state, ch, or) => {
	const closes = ch === ")" || (ch === BACKTICK && state.ticked);
	if (ch === "(") state.parens++;
	if (ch === ")") state.parens = Math.max(0, state.parens - 1);
	if (ch === BACKTICK) state.ticked = !state.ticked;
	const nested = state.parens > 0 || state.ticked;
	const piped = ch === "|" && !or;
	state.simple.push(newSimple({ nested, detached: closes, piped }));
	state.output = false;
};

/** At a redirect operator: the fd written right before it is no operand. */
const dropFd = (state) => {
	if (fdBefore(state.text, state.index) !== null)
		state.simple.at(-1).words.pop();
};

/** Records the word just read as an ordinary word: whether a directory change came
    before it, and, in command position, a directory change or the command's name. A
    redirect target is only a word: it names no command, changes no folder, and the
    word after it is in command position if the target was. */
const pushWord = (state) => {
	const { word, atCommand } = state;
	const item = {
		word,
		moved: state.moved,
		dir: state.dir,
		sink: false,
		quoted: state.hadQuote,
		start: state.start,
	};
	state.words.push(item);
	noteUse(state, item);
	if (state.redirect) {
		state.redirect = false;
		state.command.redirects.push(word);
		return;
	}
	state.command.words.push(word);
	noteDirectory(state, word);
	if (atCommand && CWD_CHANGE.test(word)) {
		state.moved = state.changed = true;
		state.cdNext = true;
	}
	if (atCommand) noteName(state, word);
	if (OPENERS.has(word)) state.opened = true;
	state.atCommand = atCommand && COMMAND_PREFIXES.has(word);
};

/** A word in command position names its command, unless it is a prefix (`then`). */
const noteName = (state, word) => {
	if (COMMAND_PREFIXES.has(word)) return;
	state.command.name ??= word;
	state.program = word;
};

// A path that starts at a root, a drive, the home folder or a variable.
const ROOTED = /^([\\/]|[A-Za-z]:|~|\$|%)/;

/** After a directory change's name, its first operand is the folder the words
    after it are relative to (`dir`), joined to the one before when relative
    (`cd ~ && cd .aws`). The guard judges a moved word in that folder too. */
const noteDirectory = (state, word) => {
	if (!state.cdNext || word.startsWith("-")) return;
	state.cdNext = false;
	state.dir =
		state.dir === null || ROOTED.test(word) ? word : `${state.dir}/${word}`;
};

/** Records the word just read as a heredoc's delimiter: the heredoc joins its simple
    command. */
const takeDelimiter = (state) => {
	state.command.heredocs.push({
		...state.delimiter,
		...markerOf(state.word, state.hadQuote),
	});
	state.delimiter = null;
};

/** Ends the word being read in `state`, if there is one. */
const endWord = (state) => {
	if (state.word === null) return;
	if (state.delimiter === null) pushWord(state);
	else takeDelimiter(state);
	state.word = null;
	state.hadQuote = false;
};

/** Ends the simple command being read: its heredocs wait for the next line break,
    each marked by whether it is a sink: its command is one, and no compound opener
    came before it and no pipe, subshell or substitution follows on its line. A sink's
    `documents` are the files its body lands in (documentsOf). */
const endCommand = (state) => {
	const sinkCommand = isSinkCommand(state.command);
	const documents = sinkCommand ? documentsOf(state.command) : null;
	for (const heredoc of state.command.heredocs)
		state.waiting.push({
			...heredoc,
			sinkCommand: sinkCommand && !heredoc.run,
			documents,
		});
	state.command = newCommand();
	state.delimiter = null;
};

/** A body read line by line, with fresh quote state per line, so a quote on one line
    (`don't`) never hides a later one; a directory change on one line moves the lines
    after it. `flat` reads each line as data (no comments or nested heredocs). Its
    `words`, and `changed` when a line of its own changes directory. */
const readLines = (body, moved, flat) => {
	const words = [];
	let now = moved;
	let changed = false;
	for (const line of body.split("\n")) {
		const state = readShell(line, { bash: true, flat, moved: now });
		for (const word of state.words) words.push(word);
		now = state.moved;
		changed ||= state.changed;
	}
	return { words, changed };
};

/** A sink body word: data, judged by existence, unless the shell would expand it. It
    keeps the `moved` state from before its heredoc: a `cd` in data is only text. */
const sinkWord = (moved) => (item) => ({
	...item,
	moved,
	sink: isLiteralWord(item.word),
});

// `F=.env` on a command line, `k=s.key` in a program: the value may be a file.
const ASSIGNED_VALUE = /^[A-Za-z_]\w*=(.+)$/;

/** A word of a program or of written text: an unquoted name of code in it
    (`isAttribute`) is an attribute, never a file (see isSpaced). It is looked for in
    `dir` too, the folder a directory change before the heredoc names. Every word keeps
    `isAttribute`, for the backticks a longer one may hold (substitutionPaths). */
const codeWord = (isAttribute, dir) => (item) => {
	if (item.quoted) return { ...item, isAttribute };
	const assigned = ASSIGNED_VALUE.exec(item.word)?.[1] ?? "";
	// `k=s.key`: the name on the right is the one that may be a file.
	if (isCodeName(assigned))
		return { ...item, word: assigned, isAttribute, code: true, dir };
	return isAttribute(item.word)
		? { ...item, isAttribute, code: true, dir }
		: { ...item, isAttribute };
};

/** Which words of a body read are names of code: any name in written text, those
    written as code every time in a program (attributesOf), or null for a body whose
    words are all judged as they are. */
const attributeTest = (heredoc, read) => {
	if (isSinkBody(heredoc, read)) return isCodeName;
	if (!isCodeBody(heredoc, read)) return null;
	const names = attributesOf(read.body);
	return (word) => names.has(word);
};

/** One heredoc body read: its `words`, and `changed` when a directory change of its
    own may move the words after the heredoc (never the `moved` state carried in: a
    header `cd` after the operator moves only the words after that `cd`). A sink body's words are read line by line as
    data (a `#` or `<<` in it hides no word) and marked `sink` (see sinkWord); it is
    only text, so it moves nothing, not even its own later words. A RUN body's
    words are judged by name, as the union of its line-by-line reading and a flat
    reading of the whole body (one quote state across its lines, no comments or
    nested heredocs, as before heredocs were parsed): a quote or comment misread in
    either one never hides a word from both. A RUN body may run in this shell
    (`. /dev/stdin`, `source`, `eval`), so a directory change in either reading
    moves the words after it. `read` is the body as heredocBodyAt found it; an
    unterminated body is never a sink. `masks` says whether its span leaves the flat
    base reading (a sink body with no directory change before it),
    `isAttribute` which of its words are names of code (attributeTest). */
const readBody = (heredoc, read) => {
	const { body } = read;
	const isAttribute = attributeTest(heredoc, read);
	if (isSinkBody(heredoc, read)) {
		const data = readLines(body, heredoc.moved, true);
		return {
			words: data.words
				.map(sinkWord(heredoc.moved))
				.map(codeWord(isAttribute, heredoc.dir)),
			changed: false,
			masks: !heredoc.moved,
			isAttribute,
		};
	}
	const lines = readLines(body, heredoc.moved, false);
	const whole = readShell(body, {
		bash: true,
		flat: true,
		moved: heredoc.moved,
	});
	const words = [...lines.words, ...whole.words];
	return {
		words:
			isAttribute === null
				? words
				: words.map(codeWord(isAttribute, heredoc.dir)),
		changed: lines.changed || whole.changed,
		masks: false,
		isAttribute,
	};
};

/** Marks every word of `words` from `index` to `end` as `moved`: the header words
    after a heredoc operator on its line run after its body, so a directory change in a
    body the shell may run in place moves them without retro-marking earlier bodies
    already pushed onto `words`. */
const moveFrom = (words, index, end) => {
	for (let at = index; at < end; at++)
		words[at] = { ...words[at], moved: true };
};

/** A waiting heredoc as its body is read: moved by what came before it, and neither a
    sink nor a program once the reading is unsure. */
const settledHeredoc = ({ moved, unsure }, waiting) => ({
	...waiting,
	moved: waiting.moved || moved,
	sinkCommand: waiting.sinkCommand && !unsure,
	program: unsure ? null : waiting.program,
});

/** True when the body read (`start` its offset in `text`) is prose: a sink body that is
    printed, sent, or written only to documents, in a command that surely never runs it. */
const isProse = (text, start, heredoc, read) =>
	heredoc.documents !== null &&
	isSinkBody(heredoc, read) &&
	!couldRun(
		`${text.slice(0, start)}${text.slice(read.end)}`,
		heredoc.documents,
	);

/** What a prose body adds: no word, no directory change. */
const PROSE = {
	words: [],
	changed: false,
	masks: true,
	isAttribute: null,
};

/** At a line break: reads the waiting heredoc bodies in order and moves past them.
    The span of each sink body read with no directory change before it, and of each prose
    body, is kept in `masked`: only those words leave the flat base reading (see
    shellPaths). Each body starts moved when its operator came after a directory change
    or a body read before it (on the same line) has one. */
const readBodies = (state) => {
	let next = state.index;
	const headerEnd = state.words.length;
	for (const waiting of state.waiting) {
		const heredoc = settledHeredoc(state, waiting);
		const read = heredocBodyAt(state.text, next + 1, heredoc);
		if (joinsLines(heredoc, read)) state.unsure = state.opened = true;
		const { words, changed, masks, isAttribute } = isProse(
			state.text,
			next + 1,
			heredoc,
			read,
		)
			? PROSE
			: readBody(heredoc, read);
		if (isAttribute !== null)
			state.coded.push({ start: next + 1, end: read.end, isAttribute });
		if (masks) state.masked.push([next + 1, read.end]);
		if (changed) moveFrom(state.words, heredoc.wordIndex, headerEnd);
		// A body's offsets are its own, never the command's.
		for (const word of words) state.words.push({ ...word, start: undefined });
		state.moved ||= changed;
		next = read.next;
	}
	state.waiting = [];
	state.index = next;
};

/** In Bash, the next word is a redirect target (after `<`, `>`, `>>`, `<>`, `>&`,
    `<&`, `&>`, `&>>`, `>|` or `<<<`). */
const markRedirect = (state) => {
	if (state.bash) state.redirect = true;
};

/** A `<` outside quotes: in Bash, a heredoc operator waits for its delimiter, any
    other `<` marks a redirect target. */
const readRedirect = (state) => {
	const stdin = redirectsStdin(state.text, state.index);
	dropFd(state);
	if (stdin) replaceStdin(state);
	const operator = state.syntax
		? heredocOperatorAt(state.text, state.index)
		: null;
	if (operator === null) {
		markRedirect(state);
		return;
	}
	const after = state.index + operator.length;
	state.delimiter = {
		strip: operator.strip,
		moved: state.moved,
		dir: state.dir,
		program: stdin ? state.program : null,
		wordIndex: state.words.length,
		run: state.opened || pipedOnLine(state.text, after) || !stdin,
	};
	state.index = after - 1;
};

/** A stdin redirection: the heredocs read before it in its simple command are no
    longer its stdin, so none of them is fed to a sink. */
const replaceStdin = (state) => {
	for (const heredoc of state.command.heredocs) heredoc.run = true;
};

/** A `>` outside quotes: it marks a redirect target, and `0>` replaces stdin too. The
    `>` of a `<>` opens its target to read as well, so it is no output. */
const readOutput = (state) => {
	dropFd(state);
	markRedirect(state);
	state.output = state.text[state.index - 1] !== "<";
	if (fdBefore(state.text, state.index) === "0") replaceStdin(state);
};

/** True when the character right before the operator being read is a real,
    unescaped `ch` operator (read by readOperator, never word text from readEscaped):
    in `cat \>| bash` the `>` is an argument, so the `|` is a pipe. */
const operatorBefore = ({ text, index, operatorAt }, ch) =>
	operatorAt === index - 1 && text[index - 1] === ch;

/** True when the `&` being read is part of a redirection (`2>&1`, `<&3`, `&>`), not
    the end of a command. */
const isRedirectAmp = (state) =>
	operatorBefore(state, ">") ||
	operatorBefore(state, "<") ||
	state.text[state.index + 1] === ">";

/** True when the `|` being read is Bash's `>|` redirection, not a pipe. */
const isClobber = (state, ch) =>
	state.bash && ch === "|" && operatorBefore(state, ">");

/** True when the `|` being read is half of `||`. */
const isOr = (state) =>
	state.text[state.index + 1] === "|" || operatorBefore(state, "|");

/** What an operator does to the simple command being read; `or` when it is half
    of a `||`. */
const commandEffect = (state, ch, or) => {
	if (ch === "<") readRedirect(state);
	else if (ch === ">") readOutput(state);
	else if (COMMAND_ENDS.has(ch) || or) endCommand(state);
	else if (ch === "|") state.command.unsafe = true;
	if (ch === "\n") readBodies(state);
};

/** One operator or space outside quotes: it ends the word being read. */
const readOperator = (state, ch) => {
	endWord(state);
	const amp = ch === "&" && isRedirectAmp(state);
	const clobber = isClobber(state, ch);
	const or = ch === "|" && isOr(state);
	state.operatorAt = state.index;
	if (amp || clobber) return;
	if (COMMAND_STARTS.has(ch) || ch === BACKTICK) {
		state.atCommand = true;
		state.program = null;
		state.redirect = false;
		state.cdNext = false;
		splitSimple(state, ch, or);
	} else if (ch === ")") splitSimple(state, ch, or);
	commandEffect(state, ch, or);
};

/** True when `ch`, outside quotes, ends a word. */
const endsWord = (state, ch) =>
	SPACE.test(ch) || OPERATORS.has(ch) || (state.bash && ch === BACKTICK);

/** One character inside quotes: the closing quote ends them, anything else is text. */
const readQuoted = (state, ch) => {
	if (ch === state.quote) {
		state.quote = null;
		state.ansi = false;
	} else if (state.ansi && ch === "\\") readAnsiEscape(state);
	else if (escapesInQuotes(state, ch)) state.word += state.text[++state.index];
	else if (state.quote === '"' && startsExpansion(state, ch))
		readExpansion(state);
	else if (state.quote === '"' && startsSubstitution(state, ch))
		readSubstitution(state);
	else state.word += ch;
};

/** True when `ch` is the `$` of a Bash `$(...)` command substitution. */
const startsSubstitution = (state, ch) =>
	state.bash && ch === "$" && state.text[state.index + 1] === "(";

/** A `$(...)` inside double quotes: its quotes are its own (`"$(echo ")")"`), so
    the whole substitution joins the word, to be read as a command
    (substitutionPaths). Its `(` still marks the command unsafe, as a quoted `(`
    does (markUnsafe). One with no closer is read as before, character by
    character. */
const readSubstitution = (state) => {
	markUnsafe(state);
	const end = substitutionEnd(state.text, state.index + 2);
	if (end === -1) {
		state.word += "$";
		return;
	}
	state.word += state.text.slice(state.index, end + 1);
	state.index = end;
};

// The closer of a `${...}` or `$[...]` expansion, by its opener.
const EXPANSION_CLOSERS = new Map([
	["{", "}"],
	["[", "]"],
]);
// What a `${...}` or `$[...]` may hold for this reading to keep it as word text: a name
// and the plain operators of a parameter expansion, no quote, brace, `<` or `$`.
const PLAIN_EXPANSION = /^[\w#%:@*?!./+=,^-]*$/;

/** True when `ch` is the `$` of a Bash `${...}` or `$[...]` expansion. */
const startsExpansion = (state, ch) =>
	state.syntax &&
	ch === "$" &&
	EXPANSION_CLOSERS.has(state.text[state.index + 1]);

/** A `${...}` or `$[...]` expansion: Bash reads it to its closer, so a `<<` in it
    (`${x#<<A}`, `$[1<<A]`) opens no heredoc. A plain one joins the word as text;
    any other is not matched here, so every heredoc from it on is never a sink. */
const readExpansion = (state) => {
	const closer = EXPANSION_CLOSERS.get(state.text[state.index + 1]);
	const end = state.text.indexOf(closer, state.index + 2);
	const inner = end === -1 ? "<" : state.text.slice(state.index + 2, end);
	if (!PLAIN_EXPANSION.test(inner)) {
		state.opened = true;
		state.word = `${state.word ?? ""}$`;
		return;
	}
	state.word = (state.word ?? "") + state.text.slice(state.index, end + 1);
	state.index = end;
};

/** A backslash inside Bash's `$'...'`: it escapes the next character, so `\'` closes
    no quote. Its value (`\t`, `\x41`, ...) is not decoded, so a delimiter holding one
    has an end marker this reading cannot know: its heredoc, and every later one in
    the command, is never a sink. */
const readAnsiEscape = (state) => {
	state.word += state.text[++state.index] ?? "";
	if (state.delimiter === null) return;
	state.delimiter.run = true;
	state.opened = true;
};

/** True when `ch` is the `$` of a Bash `$'...'` or `$"..."` quote outside quotes. */
const startsDollarQuote = (state, ch) =>
	state.syntax && ch === "$" && QUOTES.has(state.text[state.index + 1]);

/** Opens a `$'...'` or `$"..."` quote: Bash drops the `$` (so <<$'EOF' ends at EOF),
    and inside `$'...'` a backslash escapes any character. */
const readDollarQuote = (state) => {
	state.quote = state.text[++state.index];
	state.ansi = state.quote === "'";
	state.hadQuote = true;
	state.word ??= "";
};

/** True when `ch` is a Bash backslash that escapes the next character outside
    quotes: any character but a line break (a backslash-newline is a join). */
const escapesBare = (state, ch) =>
	state.syntax && ch === "\\" && state.index + 1 < state.text.length;

/** True when `ch` is a Bash backslash inside double quotes that escapes the next
    character: only a backslash or a `"` (before any other the backslash stays, as
    in a heredoc delimiter). Inside single quotes a backslash is always literal. */
const escapesInQuotes = (state, ch) =>
	state.syntax &&
	state.quote === '"' &&
	ch === "\\" &&
	ESCAPED_IN_QUOTES.has(state.text[state.index + 1]);

/** An escaped character outside quotes: it joins the word as text (an escaped space
    keeps the word open, an escaped `#` starts no comment) and quotes the word. */
const readEscaped = (state) => {
	state.index++;
	state.word = (state.word ?? "") + state.text[state.index];
	state.hadQuote = true;
};

/** One character outside quotes: a quote opens, a space or operator ends the word. */
const readBare = (state, ch) => {
	if (escapesBare(state, ch)) readEscaped(state);
	else if (startsDollarQuote(state, ch)) readDollarQuote(state);
	else if (startsExpansion(state, ch)) readExpansion(state);
	else if (QUOTES.has(ch)) {
		state.quote = ch;
		state.hadQuote = true;
		state.word ??= "";
	} else if (startsComment(state, ch)) skipComment(state);
	else if (endsWord(state, ch)) readOperator(state, ch);
	else state.word = (state.word ?? "") + ch;
};

/** True when `ch`, outside quotes, starts a Bash comment: a `#` starting a word. */
const startsComment = (state, ch) =>
	state.syntax && ch === "#" && state.word === null;

/** Steps to the end of the comment being read: up to, not past, its line break. */
const skipComment = (state) => {
	const end = state.text.indexOf("\n", state.index);
	state.index = (end === -1 ? state.text.length : end) - 1;
};

/** In Bash, outside single quotes: steps over a backslash-newline, which joins two
    lines into one, and says whether it did. Fail closed: any continuation before a
    heredoc body starts marks `unsure` and `opened` so every waiting and later heredoc
    of that command is forced to RUN, while a continuation on a later line leaves an
    already-finished sink alone. */
const skipsJoin = (state) => {
	if (!state.syntax || state.quote === "'") return false;
	const joined = joinedLineAt(state.text, state.index);
	if (joined > 0) state.unsure = state.opened = true;
	state.index += Math.max(joined - 1, 0);
	return joined > 0;
};

/** A `(` or backtick, even quoted: its simple command is no sink, and neither is
    any heredoc after it. */
const markUnsafe = (state) => {
	state.command.unsafe = true;
	state.opened = true;
};

/** The reading state after all of `text`: its `words` and its final `moved`. */
const readShell = (text, options) => {
	const state = newState(text, options);
	for (; state.index < text.length; state.index++) {
		if (skipsJoin(state)) continue;
		const ch = text[state.index];
		if (state.word === null) state.start = state.index;
		if (UNSAFE.has(ch)) markUnsafe(state);
		(state.quote === null ? readBare : readQuoted)(state, ch);
	}
	endWord(state);
	return state;
};

/** The spans `[start, end)` of a Bash `command` that shellPaths blanks out of the flat
    base reading: its terminated sink bodies with no directory change before them.
    Exported for the real-bash oracle test (guard-heredoc-bash-oracle.test.mjs). */
export const maskedSpansOf = (command) =>
	readShell(command, { bash: true }).masked;

// `--flag=<value>` and `-flag=<value>`: the value is a path too.
const FLAG_VALUE = /^--?[^=\s]+=(.+)$/;

/** True when a word is judged only if its file exists: it holds whitespace, it is a
    sink body's word with no directory change before it, or it is a name of code. */
const isSpaced = (item) =>
	SPACE.test(item.word) ||
	(item.sink && !item.moved) ||
	item.code === true ||
	isEnvObject(item.word);

/** A shell word as the guard reads it. */
const targetWord = ({ word, moved, dir = null, isAttribute = null, use }) => ({
	word,
	moved,
	...(dir === null ? {} : { dir }),
	...(isAttribute === null ? {} : { isAttribute }),
	...(use === undefined ? {} : { use }),
});

/** The value a word gives an option or, on a command line, a variable; undefined for
    none. */
const valueIn = ({ word, use }) =>
	FLAG_VALUE.exec(word)?.[1] ??
	(use === "disk" || use === "value"
		? ASSIGNED_VALUE.exec(word)?.[1]
		: undefined);

/** Shell words (`{ word, moved, sink? }`) as `{ plain, spaced }` targets: each word,
    and the value of a `--flag=` or `-flag=` word, split by whether it is spaced. A
    word holding whitespace was one quoted argument: usually a message (`-m "guard
    .env reads"`), sometimes a path with a space (`cat "a b/.env"`), so it goes to
    `spaced`, which the guard checks against the disk instead of by name alone. A
    sink heredoc body's words go there too. */
const pathsOf = (items) => {
	const words = items
		.flatMap((item) => {
			const value = valueIn(item);
			return value === undefined ? [item] : [item, { ...item, word: value }];
		})
		.filter((item) => item.word !== "");
	return {
		plain: words.filter((item) => !isSpaced(item)).map(targetWord),
		spaced: words.filter(isSpaced).map(targetWord),
	};
};

const keyOf = ({ moved, dir = "", use = "", word }) =>
	`${moved} ${use} ${dir} ${word}`;

/** The words of every list in turn, each (same word, `moved`, `dir` and `use`) once, in
    the order first seen. */
const unionOf = (...lists) => {
	const seen = new Map();
	for (const item of lists.flat())
		if (!seen.has(keyOf(item))) seen.set(keyOf(item), item);
	return [...seen.values()];
};

/** True when `offset` lies in one of the spans `[start, end)`. */
const inSpans = (offset, spans) =>
	spans.some(([start, end]) => offset >= start && offset < end);

/** The words the flat base reading finds in the unblanked `command` that start
    outside every blanked span, less those the blanked reading (`blanked`, from
    baseShellWordsAt) already has as the same word at the same offset. Blanking a
    body can change the flat reader's quote state after it (a lone `"` in the body),
    so these are the words the v0.2.0 reader saw outside the bodies that the
    blanked reading lost. A word both readings find keeps the blanked reading's
    `moved`: a `cd` in sink data moves nothing. */
const outsideWordsOf = (command, spans, blanked) => {
	if (spans.length === 0) return [];
	const seen = new Set(blanked.map(({ start, word }) => `${start} ${word}`));
	return baseShellWordsAt(command).filter(
		({ start, word }) =>
			!inSpans(start, spans) && !seen.has(`${start} ${word}`),
	);
};

/** The flat base words (`{ word, moved, start }`) of `command`, each one written with
    no quote inside a `coded` body marked as readBody marks its words (codeWord). */
const markCode = (words, command, coded) =>
	words.map((item) => {
		const body = coded.find(
			({ start, end }) => item.start >= start && item.start < end,
		);
		if (body === undefined) return item;
		const quoted = !command.startsWith(item.word, item.start);
		return codeWord(body.isAttribute, null)({ ...item, quoted });
	});

/** Gives each word of a reading the use wordUses found (`uses`) for the same word at the
    same offset; a word it does not know is judged by name. */
const markUse = (uses) => (words) =>
	words.map((item) => {
		const found = uses.get(item.start);
		return found?.word === item.word ? { ...item, ...found } : item;
	});

/** The words of `command` that could name a file (see pathsOf). In Bash it is the
    union of the heredoc-aware reading, the flat base reading (_base-shell-words.mjs)
    of the command with its terminated, non-moved sink bodies blanked out, and the
    flat base reading of the unblanked command's words that start outside those
    bodies (outsideWordsOf): the heredoc-aware reading can only add words, except
    those sink body literals. In PowerShell it is the flat base reading alone, as
    the guard read it at v0.2.0. `inner`: the command stands in a substitution, so the
    literals of its sink bodies are left out. Every word of the command line that
    wordUses knows the use of carries it, whichever reading found it. `settled` goes in
    for the commands around this one and comes out with this one's own (isSettled). */
const commandPaths = (command, bash, { inner, settled }) => {
	const state = readShell(command, { bash });
	const around = { command, bash, inner, settled };
	const marked = markUse(wordUses(state.simple, around));
	const paths = bash
		? bashPaths(command, state, { marked, inner })
		: pathsOf(marked(baseShellWordsAt(command)));
	return { ...paths, settled: settled && isSettled(state.simple) };
};

/** The union commandPaths describes, for a Bash command read as `state`. */
const bashPaths = (command, state, { marked, inner }) => {
	const words = inner ? state.words.filter((w) => !w.sink) : state.words;
	const read = pathsOf(marked(words));
	const blanked = baseShellWordsAt(maskSpans(command, state.masked));
	const base = pathsOf(marked(markCode(blanked, command, state.coded)));
	const outside = pathsOf(
		marked(
			markCode(
				outsideWordsOf(command, state.masked, blanked),
				command,
				state.coded,
			),
		),
	);
	return {
		plain: unionOf(read.plain, base.plain, outside.plain),
		spaced: unionOf(read.spaced, base.spaced, outside.spaced),
	};
};

// Past this many nested substitutions, a body is read flat (_base-shell-words.mjs):
// it still adds every word, at a bounded cost.
const MAX_SUBSTITUTION_DEPTH = 8;

/** Where the first command substitution in a word starts its command (after `$(`,
    or in Bash after a backtick), or -1 when it has none. */
const substitutionStart = (word, bash) => {
	const starts = [word.indexOf("$(")]
		.filter((at) => at !== -1)
		.map((at) => at + 2);
	const tick = bash ? word.indexOf(BACKTICK) : -1;
	if (tick !== -1) starts.push(tick + 1);
	return starts.length === 0 ? -1 : Math.min(...starts);
};

/** The words of the command substitutions inside quoted words (`"$(<.env)"`): a word
    that holds one runs the rest of the word from its opener as a command (its closer
    is an operator there, and a later substitution in it is read by the same rule).
    A sink heredoc body in it is data (a commit message), so its literals are not
    read; the word itself was already judged as a whole. Each word keeps its own
    `moved` and adds the word's. In a program or a written text a backtick or a
    `$(` is text, so a name of code after one is still an attribute (isSpaced). */
const substitutionPaths = (items, bash, { depth, settled }) => {
	const nested = items.flatMap((item) => {
		const start = substitutionStart(item.word, bash);
		if (start === -1) return [];
		const body = item.word.slice(start);
		const read =
			depth >= MAX_SUBSTITUTION_DEPTH
				? pathsOf(baseShellWords(body))
				: shellPaths(body, bash, { depth: depth + 1, settled });
		const move = (list) =>
			list.map(({ word, moved, dir, use }) => ({
				word,
				moved: moved || item.moved,
				dir: dir ?? item.dir,
				use,
			}));
		const isAttribute = ({ word }) => item.isAttribute?.(word) === true;
		return [
			{
				plain: move(read.plain.filter((word) => !isAttribute(word))),
				spaced: move([...read.spaced, ...read.plain.filter(isAttribute)]),
			},
		];
	});
	return {
		plain: nested.flatMap((read) => read.plain),
		spaced: nested.flatMap((read) => read.spaced),
	};
};

/** The words of `command` (commandPaths), with those of the command substitutions
    inside its quoted words (substitutionPaths). `depth` counts the substitutions
    this command is nested in, `settled` whether those leave the disk as it is. */
const shellPaths = (command, bash, { depth = 0, settled = true } = {}) => {
	const words = commandPaths(command, bash, { inner: depth > 0, settled });
	const nested = substitutionPaths([...words.plain, ...words.spaced], bash, {
		depth,
		settled: words.settled,
	});
	// Appended, not merged: the command's own reading stays exactly as it was.
	return {
		plain: [...words.plain, ...nested.plain],
		spaced: [...words.spaced, ...nested.spaced],
	};
};

// File-name patterns that pick secret files, each with its kind, and the ones that
// pick only safe files even though a secret pattern also takes them.
const SECRET_GLOBS = [
	["env file", [".env*", "*.env"]],
	["key or certificate file", ["*.pem", "*.key", "*.p12", "*.pfx", "*.jks"]],
	["SSH private key", ["id_rsa*", "id_dsa*", "id_ecdsa*", "id_ed25519*"]],
	[
		"credentials file",
		[
			".netrc",
			"_netrc",
			".pypirc",
			".git-credentials",
			".credentials.json",
			"application_default_credentials.json",
			"credentials.tfrc.json",
			"*.tfstate",
			"*.tfstate.backup",
		],
	],
];
// The same templates isEnvFile exempts (source-vocab.mjs ENV_TEMPLATE_RE), in both
// the `.env*.<ext>` and the `*.env.<ext>` shapes.
const TEMPLATE_EXTS = ["example", "sample", "template", "dist"];
const SAFE_GLOBS = [
	...TEMPLATE_EXTS.flatMap((ext) => [`.env*.${ext}`, `*.env.${ext}`]),
	"*.pub",
];

/** A file-name pattern as a regex over a glob's own text (`*` takes anything,
    a `*` in that text included), in any case. */
const patternOf = (glob) =>
	new RegExp(
		`^${glob.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replaceAll("*", ".*")}$`,
		"i",
	);
const SECRET_PATTERNS = SECRET_GLOBS.flatMap(([kind, globs]) =>
	globs.map((glob) => [kind, patternOf(glob)]),
);
const SAFE_PATTERNS = SAFE_GLOBS.map(patternOf);

// A glob of many `{a,b}` groups grows fast; past this many forms the rest is left out.
const MAX_FORMS = 1000;

/** `glob` with each simple (not nested) `{a,b}` group expanded, at most MAX_FORMS. */
const expandBraces = (glob) => {
	const forms = [];
	const pending = [glob];
	while (pending.length > 0 && forms.length < MAX_FORMS) {
		const next = pending.pop();
		const group = /\{([^{}]*)\}/.exec(next);
		if (group === null) forms.push(next);
		else
			for (const alt of group[1].split(","))
				pending.push(
					next.slice(0, group.index) +
						alt +
						next.slice(group.index + group[0].length),
				);
	}
	return forms;
};

/** The kind of secret file a Grep `glob` picks by name, or null when it picks none. */
export const globSecretKind = (glob) => {
	for (const form of expandBraces(glob)) {
		const slashed = form.replaceAll("\\", "/");
		const base = slashed.slice(slashed.lastIndexOf("/") + 1);
		if (SAFE_PATTERNS.some((re) => re.test(base))) continue;
		const hit = SECRET_PATTERNS.find(([, re]) => re.test(base));
		if (hit) return hit[0];
	}
	return null;
};

const isText = (value) => typeof value === "string" && value !== "";

/** What a tool call would read: `files` (paths a tool opens, checked by their real
    path too), `words` (shell words `{ word, moved }`, checked as written and by their
    real path), `spaced` (the same for quoted shell words holding whitespace, a hit
    only when that file exists) and `globs` (Grep patterns). A field that is not a
    non-empty string adds nothing. */
export const targetsOf = (toolName, input) => {
	const targets = { files: [], words: [], spaced: [], globs: [] };
	if (FILE_TOOLS.has(toolName))
		targets.files.push(
			...[input.file_path, input.notebook_path].filter(isText),
		);
	if (toolName === "Grep") {
		if (isText(input.path)) targets.files.push(input.path);
		if (isText(input.glob)) targets.globs.push(input.glob);
	}
	if (SHELL_TOOLS.has(toolName) && isText(input.command)) {
		const { plain, spaced } = shellPaths(input.command, toolName === "Bash");
		targets.words.push(...plain);
		targets.spaced.push(...spaced);
	}
	return targets;
};
