// _bash-words.mjs: how the subagent Bash allowlist (_shared.mjs) reads a command: its
// quoted spans masked, its segments, a segment's words, and the literal values of the
// one-letter variables it sets (withValues). Pure string work: no file system.
//
// Importable: maskQuoted, segmentsIn, wordsOf, withValues.

const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g;
const SEPARATOR = /\|\||&&|[;|\r\n]/g;

/** `command` with every quoted span, its quotes included, written as underscores. An
    unbalanced quote is left unmasked, so the checks fail closed. */
export const maskQuoted = (command) =>
	command.replace(QUOTED, (m) => "_".repeat(m.length));

/** The command's segments split on separators outside quotes, as written, each with the
    separator `before` it ("" for the first) and the offset where it starts. */
export const segmentsIn = (command) => {
	const segments = [];
	let start = 0;
	let before = "";
	for (const m of maskQuoted(command).matchAll(SEPARATOR)) {
		segments.push({ text: command.slice(start, m.index), before, start });
		[before] = m;
		start = m.index + before.length;
	}
	segments.push({ text: command.slice(start), before, start });
	return segments;
};

// ---- words ----

const WORD = /(?:'[^']*'|"(?:[^"\\]|\\.)*"|\\[\s\S]|[^\s'"\\])+/g;
const QUOTING = /'([^']*)'|"((?:[^"\\]|\\.)*)"|\\([\s\S])/g;
// `{a,b}` or `{1..3}` outside quotes: bash makes other words of it.
const BRACES = /\{[^{}\s]*(?:,|\.\.)/;

const unquoted = (word) =>
	word.replace(
		QUOTING,
		(_, single, double, escaped) =>
			single ?? double?.replace(/\\(["\\$`])/g, "$1") ?? escaped,
	);

/** The words of one segment as its program gets them, or null when a brace expansion
    outside quotes hides them. */
export const wordsOf = (segment) =>
	BRACES.test(maskQuoted(segment))
		? null
		: (segment.match(WORD) ?? []).map(unquoted);

// ---- variables ----

// `P=<value>` as a whole segment. Only a one-letter name, so it can never be a variable a
// program reads (PATH, GIT_EXTERNAL_DIFF, RIPGREP_CONFIG_PATH).
const ASSIGNMENT =
	/^\s*([A-Za-z])=(?:"([^"`\\]*)"|'([^']*)'|([^\s"'`\\]*))\s*$/;
// What a value may hold: nothing bash would expand, split a command on or run.
const LITERAL = /^[\w./:@~+, -]*$/;
const IS_CD = /^\s*cd\s+\S/;
const COMMENT = /(?:^|\s)#/;

/** `text` with each `$X` and `${X}` whose value is known written out. */
const filled = (text, values) =>
	text.replace(
		/\$(?:\{([A-Za-z])\}|([A-Za-z])(?!\w))/g,
		(whole, braced, bare) => values.get(braced ?? bare) ?? whole,
	);

/** The variable a segment sets, `{ name, value }`, or null when it sets none or its value
    is not literal once the variables already known are written out. */
const assignmentIn = (text, values) => {
	const m = ASSIGNMENT.exec(text);
	if (m === null) return null;
	const [, name, double, single, bare] = m;
	const value = single ?? filled(double ?? bare, values);
	return LITERAL.test(value) ? { name, value } : null;
};

/** True when bash surely reaches the segment in this shell: it starts the command or
    follows a real `;` or line break, or a `&&` after a `cd` or an assignment so reached.
    A `;` in a comment or after a backslash separates nothing, and neither does a line
    break after a backslash, a `|` or a `&`: the command goes on. */
const isReached = (masked, { before, start }, isAfterSetup) => {
	if (before === "") return true;
	if (before === "&&") return isAfterSetup;
	const earlier = masked.slice(0, start - before.length);
	if (before === "\n") return !/[\\|&]\s*$/.test(earlier);
	const line = earlier.slice(earlier.lastIndexOf("\n") + 1);
	return before === ";" && !line.endsWith("\\") && !COMMENT.test(line);
};

// What ends a segment that ran as a whole command in this shell ("" is the end). A `|`
// runs it in a shell of its own, and after a `||` nothing is sure.
const WHOLE = new Set(["", ";", "&&", "\n"]);

/** `command` with its one-letter assignments taken out and each value written where it is
    used after that, so the checks read the words bash will use: a value cannot carry a
    forbidden option past them. An assignment bash may skip, or whose value is not
    literal, stays as written, and so does every `$` it would have filled. */
export const withValues = (command) => {
	const masked = maskQuoted(command);
	const values = new Map();
	let isSetup = false;
	let text = "";
	const segments = segmentsIn(command);
	for (const [at, segment] of segments.entries()) {
		const isWhole = WHOLE.has(segments[at + 1]?.before ?? "");
		const isSure = isWhole && isReached(masked, segment, isSetup);
		const set = isSure ? assignmentIn(segment.text, values) : null;
		text += segment.before;
		if (set === null) text += filled(segment.text, values);
		else values.set(set.name, set.value);
		isSetup = isSure && (set !== null || IS_CD.test(segment.text));
	}
	return text;
};
