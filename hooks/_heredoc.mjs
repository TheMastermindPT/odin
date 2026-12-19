// _heredoc.mjs: the heredoc pieces of a Bash command, for the secret-read guard's
// shell reader (_secret-read-targets.mjs). Pure string work: no file system.
//
//   operator   `<<` or `<<-` (not `<<<`, a here-string, whose word stays a word)
//   line       a backslash-newline joins two lines into one, so a heredoc's line
//              runs on past it
//   body       the lines after the line holding the operator, up to a line equal to
//              the end marker (leading tabs stripped first for `<<-`); an
//              unterminated body runs to the end of the command and is never a sink
//   sink       a body fed to `cat` or `tee` in a simple command with no `|`, `(` or
//              backtick, with no `|` (other than an unescaped `||`), `(` or backtick
//              on the rest of its line, is written out, not run; with an unquoted
//              marker, a body holding `$(` or a backtick is run by the shell's own
//              expansion, so it is no sink, and neither is an unterminated body
//   literal    a sink body word holding nothing the shell would expand (`$`, `*`,
//              `?`, `[`, `{`, a leading `~`): only such a word may be judged by
//              existence, since an expanded word never exists as written
//   mask       a span of text blanked out with spaces, its line breaks kept
//   joined     with an unquoted marker, bash joins a body line ending in a backslash
//              to the next before it looks for the marker; this reading does not, so
//              such a body is never a sink, and no later heredoc of the command is
//   stdin      only the heredoc that ends up as its command's stdin is fed to it: a
//              later stdin redirection (`<<`, `<<<`, `<`, `0<`, ...) replaces it, and
//              one on another fd (`3<<M`, `{fd}<<M`) is never read
//
// Importable: heredocOperatorAt, markerOf, heredocBodyAt, maskSpans, isSinkCommand,
// isSinkBody, isCodeBody, isLiteralWord, joinedLineAt, pipedOnLine, fdBefore, redirectsStdin,
// joinsLines.

import { launchesPrograms } from "./_code-names.mjs";

// The commands whose heredoc body is data: they write it out, never run it.
const SINKS = new Set(["cat", "tee"]);
// What the shell expands, and so runs, inside a body whose marker is unquoted.
const EXPANSION = /\$\(|`/;
// What the shell expands in a word: a parameter, a glob, a brace group, a `~`.
const EXPANDS = /[$*?[{]|^~/;
// A body line ending in a backslash: with an unquoted marker the shell joins it to the
// next line before it looks for the end marker (`E\` then `OF` is the line `EOF`).
const JOINS_LINE = /\\\r?$/m;
// A backslash-newline: the shell joins the two lines into one.
const JOINED_LINE = /\\\r?\n/y;

/** The heredoc operator at `index` of `text`: `{ length, strip }` (`strip` for
    `<<-`), or null when none starts there (a lone `<`, or any `<` of `<<<`). */
export const heredocOperatorAt = (text, index) => {
	const isOperator =
		text[index] === "<" &&
		text[index + 1] === "<" &&
		text[index - 1] !== "<" &&
		text[index + 2] !== "<";
	if (!isOperator) return null;
	return text[index + 2] === "-"
		? { length: 3, strip: true }
		: { length: 2, strip: false };
};

/** The end marker of a delimiter `word` (its quotes and escapes already removed, as
    Bash does: a backslash outside quotes escapes the next character, inside single
    quotes it stays, inside double quotes it escapes only a backslash or a `"`), and
    whether it was quoted: a quote or escape anywhere in it stops expansion in the
    body. */
export const markerOf = (word, hadQuote) => ({
	marker: word,
	quoted: hadQuote,
});

/** One body line as compared with the end marker. */
const markerLine = (line, strip) => {
	const bare = line.replace(/\r$/, "");
	return strip ? bare.replace(/^\t+/, "") : bare;
};

/** The heredoc body that starts at `start` of `text`: `{ body, end, next, terminated }`,
    where `end` is the index where its marker line starts and `next` the index of the
    line break ending that line; for an unterminated body both are the end of `text`
    and `terminated` is false. */
export const heredocBodyAt = (text, start, { marker, strip }) => {
	const lines = [];
	let at = start;
	while (at < text.length) {
		const found = text.indexOf("\n", at);
		const end = found === -1 ? text.length : found;
		const line = text.slice(at, end);
		if (markerLine(line, strip) === marker)
			return { body: lines.join("\n"), end: at, next: end, terminated: true };
		lines.push(line);
		at = end + 1;
	}
	const end = text.length;
	return { body: lines.join("\n"), end, next: end, terminated: false };
};

/** `text` with each span `[start, end)` of `spans` blanked out: every character but a
    line break becomes a space, so the lines around it stay put. */
export const maskSpans = (text, spans) => {
	let masked = text;
	for (const [start, end] of spans)
		masked =
			masked.slice(0, start) +
			masked.slice(start, end).replace(/[^\n]/g, " ") +
			masked.slice(end);
	return masked;
};

/** True when a simple command (`{ name, unsafe }`: its first non-prefix word, and
    whether it holds a `|`, `(` or backtick) writes its heredoc bodies out. */
export const isSinkCommand = ({ name, unsafe }) => SINKS.has(name) && !unsafe;

/** True when a body read (`{ body, terminated }`, from heredocBodyAt) is data: it
    ends at its marker, its command is a sink, and the shell does not expand it (a
    quoted marker, or no `$(` or backtick in it). */
export const isSinkBody = ({ sinkCommand, quoted }, { body, terminated }) =>
	terminated &&
	sinkCommand &&
	(quoted || !EXPANSION.test(body)) &&
	!joinsLines({ quoted }, { body });

/** True when a body read is a program its command runs as Python or JavaScript
    (`program.code`, _code-names.mjs), as written: it ends at its marker, the shell
    expands nothing in it, and it starts no other program. */
export const isCodeBody = ({ program, quoted }, { body, terminated }) =>
	terminated &&
	program?.code === true &&
	!launchesPrograms(body) &&
	(quoted || !EXPANSION.test(body)) &&
	!joinsLines({ quoted }, { body });

/** True when a body read (`{ body }`, from heredocBodyAt) under an unquoted marker has a
    line ending in a backslash: bash joins it to the next line before it looks for the
    marker, so it may end the body before the line this reading ends it at. */
export const joinsLines = ({ quoted }, { body }) =>
	!quoted && JOINS_LINE.test(body);

/** The length of the backslash-newline (`\` then a line break, CRLF too) at `index`
    of `text`, which joins two lines into one, or 0 when none starts there. */
export const joinedLineAt = (text, index) => {
	JOINED_LINE.lastIndex = index;
	return JOINED_LINE.test(text) ? JOINED_LINE.lastIndex - index : 0;
};

/** The index where the line holding `from` ends in `text`: its first line break not
    joined to the next line by a backslash, or the end of `text`. */
const lineEndAt = (text, from) => {
	for (let at = from; at < text.length; at++) {
		const joined = joinedLineAt(text, at);
		if (joined > 0) at += joined - 1;
		else if (text[at] === "\n") return at;
	}
	return text.length;
};

// A `||` operator: neither `|` is escaped (in `\||` the second `|` is a pipe).
const OR_OPERATOR = /(?<!\\)\|\|/g;

/** True when the rest of the line from `from` (joined across backslash-newlines and
    `;`) holds a `|` (not an unescaped `||`), a `(` or a backtick: the heredoc there
    may feed a pipe, a subshell or a substitution, so it is no sink. */
export const pipedOnLine = (text, from) =>
	/[|(`]/.test(
		text.slice(from, lineEndAt(text, from)).replace(OR_OPERATOR, ""),
	);

// The fd written right before a redirect operator: digits or a `{name}` word.
const FD_PREFIX = /(?:^|[\s;&|()<>])(\d+|\{[A-Za-z_]\w*\})$/;

/** The fd written right before the redirect operator at `index` of `text` (`3`,
    `{fd}`), or null when none is. */
export const fdBefore = (text, index) =>
	FD_PREFIX.exec(text.slice(0, index))?.[1] ?? null;

/** True when the `<` redirect at `index` of `text` acts on stdin: no fd is written
    right before it, or fd 0 is (`3<<M` and `{fd}<<M` feed no command's stdin). */
export const redirectsStdin = (text, index) => {
	const fd = fdBefore(text, index);
	return fd === null || fd === "0";
};

/** True when the shell would take `word` as written: no parameter, glob, brace group
    or leading `~` in it. */
export const isLiteralWord = (word) => !EXPANDS.test(word);
