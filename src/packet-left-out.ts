// packet-left-out.ts: the note after a packet's intent excerpt (section 3) that says what
// the excerpt leaves out, so a reader knows whether to open intent.md: the decisions the
// slice does not cite, by id and short title, and the headings of the dropped sections.
// Both lists are bounded, with a count for the rest; "nothing" is said only when both are
// empty. No backticks but the file's own: `odin fix-packet` reads a backticked path in a
// changed packet line as a file the fix touches.

import { code } from "./packet-model.ts";
import type { Markdown, RepoPath } from "./packet-types.ts";

export type LeftOutDecision = { readonly id: string; readonly title: string };

export type LeftOut = {
	readonly decisions: readonly LeftOutDecision[];
	/** Heading lines as intent.md has them (`## Slices`). */
	readonly headings: readonly string[];
};

const MAX_DECISIONS = 20;
const MAX_HEADINGS = 12;
const MAX_CHARS = 60;

/** `text` cut at a word to at most MAX_CHARS characters and an ellipsis. */
const short = (text: string): string => {
	const chars = [...text];
	if (chars.length <= MAX_CHARS) return text;
	const cut = chars.slice(0, MAX_CHARS).join("");
	return `${cut.replace(/\s+\S*$/, "").trimEnd()}…`;
};

const CODE_SPAN = /(`+)(.*?)\1/g;
// What may stand between a decision's id and its title: the end of the id's own markup, one
// separator, and the start of a bold title.
const SEPARATOR =
	/^(?:\*\*|[`\]])*\s*(?:[:.\u2013\u2014-](?=[\s*]))?(?:\*\*)?\s*/;
// A title starts with a word or a code span, and not with another id (`D1 to D4`, `D2, D3`).
const TITLE_START = /^[\p{L}\p{N}`"'*]/u;
const OTHER_ID = /^(?:(?:to|through|and|or)\s+)?[*`]*[A-Z]{1,4}-?\d/;
const SENTENCE_END = /(?<!\b(?:e\.g|i\.e|etc|vs|cf))\.(?=\s|$)|[:;](?=\s|$)/i;
// Left after the markup is taken off: a path glob or an open code span.
const UNCLEAR = /`|\/\*|\*[/.]/;

/** `text` without the marks of its code spans and emphasis, or "" when that is unclear. */
const unmarked = (text: string): string => {
	if (UNCLEAR.test(text.replace(CODE_SPAN, ""))) return "";
	return text.replace(/(`+)(.*?)\1|\*+/g, (_, _ticks, inside) => inside ?? "");
};

/** The short title of the decision `id` that `line` opens: the bold text the id is in or
    that follows it, else the first sentence after the id; "" when none is clearly there. */
export const titleOf = (line: string, id: string): string => {
	const text = line.slice(line.indexOf(id) + id.length).replace(SEPARATOR, "");
	if (!TITLE_START.test(text) || OTHER_ID.test(text)) return "";
	const before = line.slice(0, line.length - text.length);
	const inBold = before.split("**").length % 2 === 0;
	// A code span's own characters end no title.
	const masked = text.replace(CODE_SPAN, (span) => "x".repeat(span.length));
	const end = masked.search(inBold ? /\*\*/ : SENTENCE_END);
	const title = unmarked(end === -1 ? text : text.slice(0, end));
	return short(title.trim().replace(/[.:;,]+$/, ""));
};

/** The headings as the note names them. The author's reasons are read last, as the packet's
    own Developer Context is. */
const headingNames = (headings: readonly string[]): string[] =>
	headings
		.map((heading) => short(heading.replaceAll("`", "").trim()))
		.map((name) =>
			/^#+ Developer Context\b/i.test(name)
				? `${name} (only after your own view)`
				: name,
		);

/** The first `max` of `items`, and a count for the rest. */
const bounded = (items: readonly string[], max: number): string => {
	const more = items.length - max;
	const shown = items.slice(0, max).join("; ");
	return more > 0 ? `${shown}; and ${more} more` : shown;
};

/** The note on what the excerpt of the intent file at `path` leaves out. A packet
    `forCross` gives ids and counts only: a title cut short could carry part of a private
    term past the pre-send gate. */
export const leftOutNote = (
	path: RepoPath,
	left: LeftOut,
	forCross = false,
): Markdown => {
	const { decisions, headings } = left;
	if (decisions.length === 0 && headings.length === 0)
		return `**Left out of this excerpt:** nothing but the frontmatter of ${code(path)}.`;
	const named = decisions.map(({ id, title }) =>
		forCross ? id : `${id} ${title}`.trim(),
	);
	const titles = forCross
		? ", headings not shown for --for-cross"
		: `: ${bounded(headingNames(headings), MAX_HEADINGS)}`;
	return [
		`**Left out of this excerpt** (read it in ${code(path)}, under the heading named):`,
		"",
		...(named.length
			? [
					`- ${named.length} decision(s) this slice does not cite, under Decisions: ${bounded(named, MAX_DECISIONS)}`,
				]
			: []),
		...(headings.length ? [`- ${headings.length} section(s)${titles}`] : []),
	].join("\n");
};

/** What the excerpt leaves out, as the packet's data gives it: every id and heading, no
    heading text `forCross`. */
export const leftOutData = (left: LeftOut, forCross: boolean) => ({
	decisions: left.decisions.map(({ id }) => id),
	sections: forCross ? null : left.headings,
	section_count: left.headings.length,
});
