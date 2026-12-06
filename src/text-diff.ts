// text-diff.ts: the unified diff of one file's exact text before and after, for a
// command that shows what it would write before it writes it (`odin init`).
//
// The lines are compared as written, each with its own line ending (a CR stays part of
// its line), so a CRLF file reads as CRLF. The changed lines run from the first line that
// differs to the last one, with up to 3 lines of context on each side, in one hunk: never
// the smallest diff when two changes lie far apart, but always one `patch` applies. A
// last line with no newline is marked `\ No newline at end of file`, as git marks it.
// A file that did not exist is `--- /dev/null`; equal texts have no diff (`""`).
//
// Importable: unifiedDiff.

const CONTEXT = 3;
const NO_NEWLINE = "\\ No newline at end of file";

/** The lines of `text`, each with its own `\n` (the last one without, when the text
    ends with no newline). */
const linesOf = (text: string): string[] =>
	text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** How many lines `a` and `b` share at their start. */
const sharedStart = (a: readonly string[], b: readonly string[]): number => {
	const room = Math.min(a.length, b.length);
	let i = 0;
	while (i < room && a[i] === b[i]) i++;
	return i;
};

/** How many lines `a` and `b` share at their end, past the first `start` lines. */
const sharedEnd = (
	a: readonly string[],
	b: readonly string[],
	start: number,
): number => {
	let i = 0;
	const room = Math.min(a.length, b.length) - start;
	while (i < room && a[a.length - 1 - i] === b[b.length - 1 - i]) i++;
	return i;
};

/** `lines`, each marked by `mark`, a line with no newline followed by git's note. */
const marked = (mark: string, lines: readonly string[]): string[] =>
	lines.flatMap((line) =>
		line.endsWith("\n")
			? [`${mark}${line}`]
			: [`${mark}${line}\n`, `${NO_NEWLINE}\n`],
	);

/** A hunk range: `start,count`, the start the line before an empty range. */
const range = (start: number, count: number): string =>
	`${count === 0 ? start : start + 1},${count}`;

/** The unified diff of `path` from `before` (undefined: no file) to `after`, or `""`
    when they are equal. */
export const unifiedDiff = (
	path: string,
	before: string | undefined,
	after: string,
): string => {
	if (before === after) return "";
	const a = linesOf(before ?? "");
	const b = linesOf(after);
	const head = sharedStart(a, b);
	const tail = sharedEnd(a, b, head);
	const from = Math.max(0, head - CONTEXT);
	const trailing = Math.min(CONTEXT, tail);
	const endA = a.length - tail + trailing;
	const endB = b.length - tail + trailing;
	return [
		`--- ${before === undefined ? "/dev/null" : `a/${path}`}\n`,
		`+++ b/${path}\n`,
		`@@ -${range(from, endA - from)} +${range(from, endB - from)} @@\n`,
		...marked(" ", a.slice(from, head)),
		...marked("-", a.slice(head, a.length - tail)),
		...marked("+", b.slice(head, b.length - tail)),
		...marked(" ", a.slice(a.length - tail, endA)),
	].join("");
};
