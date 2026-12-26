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
// more there are. Where the rest is, the caller says.
//
// Importable: QUESTION_MAX, oneLine, cutEnd, cutStart, listed.

export const QUESTION_MAX = 1600;

const CUT = "...";

export const oneLine = (text: string): string =>
	text.replace(/\s+/g, " ").trim();

/** `text` in at most `max` characters: its start, and `...` when it goes on. */
export const cutEnd = (text: string, max: number): string =>
	text.length <= max
		? text
		: `${text
				.slice(0, max - CUT.length)
				// Never half of a character that takes two places.
				.replace(/[\uD800-\uDBFF]$/, "")
				.trimEnd()}${CUT}`;

/** The same, but its end: of a path that is the part that tells which file it is. */
export const cutStart = (text: string, max: number): string =>
	text.length <= max
		? text
		: `${CUT}${text.slice(CUT.length - max).replace(/^[\uDC00-\uDFFF]/, "")}`;

type Listing = {
	readonly max: number;
	/** Said for the `n` that are left out. */
	readonly more: (n: number) => string;
	readonly by?: string;
};

/** As many of `items`, in their order, as fit in `max` characters, and how many are left
    out. When not even the first one fits whole, its start is there if that says something. */
export const listed = (
	items: readonly string[],
	{ max, more, by = "; " }: Listing,
): string => {
	const withRest = (shown: readonly string[], count: number): string =>
		[...shown, ...(count > 0 ? [more(count)] : [])].join(by);
	for (let n = items.length; n > 0; n -= 1) {
		const text = withRest(items.slice(0, n), items.length - n);
		if (text.length <= max) return text;
	}
	const [first] = items;
	if (first === undefined) return "";
	const room = max - withRest([""], items.length - 1).length;
	if (room >= LEAST) return withRest([cutEnd(first, room)], items.length - 1);
	const rest = more(items.length);
	return rest.length <= max ? rest : "";
};

/** Fewer characters than this of an item say nothing. */
const LEAST = 40;
