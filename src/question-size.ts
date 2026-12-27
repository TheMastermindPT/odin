// question-size.ts: the one bound of every question that Odin writes for the dialog
// (AskUserQuestion of Claude Code), and how a text is made to fit in it. A question that is
// too long is refused by the tool, so the developer never sees it (odin#124: one of 2,760
// characters was; it was seen at about 2,000).
//
// The public docs (code.claude.com/docs, agent-sdk/user-input) give a header of at most 12
// characters, 1 to 4 questions and 2 to 4 options, and no limit at all for the text of a
// question, a label or a description. QUESTION_MAX is Odin's own, with room for a window
// that puts the question in a longer language.
//
// What is cut is always said: a text that is cut ends in `...`, and a list says how many
// more there are. Where the rest is, the caller says. A part that may have to be shorter is
// given as its forms, the best one first and the shortest last (`Form`); who gets the room
// is the caller's order.
//
// Importable: QUESTION_MAX, inOrder, oneLine, cutEnd, cutStart, listed, partial, Form.

export { QUESTION_MAX } from "../skills/_shared/bound-question.mjs";

const CUT = "...";

/** `text` without the characters that turn the order in which it is read. */
export const inOrder = (text: string): string =>
	text.replace(/[\u202a-\u202e\u2066-\u2069]/g, "");

export const oneLine = (text: string): string =>
	inOrder(text).replace(/\s+/g, " ").trim();

/** `text` without the start of a name in backticks that it does not end; when that is most
    of it, without the backtick only. */
const outOfSpan = (text: string): string => {
	if (text.split("`").length % 2 === 1) return text;
	const at = text.lastIndexOf("`");
	const before = text.slice(0, at);
	return before.length > text.length / 2
		? before
		: `${before}${text.slice(at + 1)}`;
};

/** `text` in at most `max` characters: its start, and `...` when it goes on. */
export const cutEnd = (text: string, max: number): string =>
	text.length <= max
		? text
		: `${outOfSpan(
				text
					.slice(0, max - CUT.length)
					// Never half of a character that takes two places.
					.replace(/[\uD800-\uDBFF]$/, ""),
			).trimEnd()}${CUT}`;

/** The same, but its end: of a path that is the part that tells which file it is. */
export const cutStart = (text: string, max: number): string =>
	text.length <= max
		? text
		: `${CUT}${text.slice(CUT.length - max).replace(/^[\uDC00-\uDFFF]/, "")}`;

/** One way to say a part of a question, and whether it says less than the whole. */
export type Form = { readonly text: string; readonly isCut: boolean };

/** `items` with fewer and fewer of them shown: first all but one, at last only one. */
export const partial = (
	items: readonly string[],
	more: (left: number) => string,
	by = "; ",
): readonly Form[] =>
	items.slice(1).map((_, i) => {
		const left = i + 1;
		const shown = items.slice(0, items.length - left);
		return { text: [...shown, more(left)].join(by), isCut: true };
	});

type Listing = {
	readonly max: number;
	/** Said for the `n` that are left out. */
	readonly more: (n: number) => string;
	readonly by?: string;
};

/** As many of `items`, in their order, as fit in `max` characters, and how many are left
    out; only that number when none fits. */
export const listed = (
	items: readonly string[],
	{ max, more, by = "; " }: Listing,
): string =>
	[{ text: items.join(by) }, ...partial(items, more, by)].find(
		({ text }) => text.length <= max,
	)?.text ?? more(items.length);
