// _substitution-end.mjs — where a `$(...)` command substitution ends, for the
// secret-read guard's reading of a substitution inside double quotes
// (_secret-read-targets.mjs). Inside a substitution the shell starts a fresh
// quote state, so a `"` there is the substitution's own (`"$(echo ")" ; cat x)"`).
//
// A small scan, not a parser: single and double quotes, backslash escapes and
// nested parentheses. A heredoc body inside is read as ordinary text, so an odd
// quote or parenthesis in it can end the scan early or late; then the guard
// reads more or less of the text as a command, which costs at worst a false
// positive, since the flat reading of the whole command still runs.
//
// Importable: substitutionEnd.

/** The index past the quote that closes the one opened at `at`, or the text's
    length when none does. */
function quoteEnd(text, at) {
	const quote = text[at];
	for (let i = at + 1; i < text.length; i++) {
		if (quote === '"' && text[i] === "\\") i++;
		else if (text[i] === quote) return i + 1;
	}
	return text.length;
}

/** The index of the `)` that closes the substitution whose command starts at
    `from` (just past its `$(`), or -1 when none does. */
export function substitutionEnd(text, from) {
	let depth = 1;
	for (let i = from; i < text.length; ) {
		const ch = text[i];
		if (ch === "'" || ch === '"') {
			i = quoteEnd(text, i);
			continue;
		}
		if (ch === "\\") i++;
		else if (ch === "(") depth++;
		else if (ch === ")" && --depth === 0) return i;
		i++;
	}
	return -1;
}
