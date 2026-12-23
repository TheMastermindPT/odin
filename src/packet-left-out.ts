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

const plain = (text: string): string => text.replace(/[*`]/g, "").trim();

/** The short title of the decision `id` that `line` opens: the bold text the id is in or
    that follows it, else the first sentence after the id; "" when there is none. */
export const titleOf = (line: string, id: string): string => {
	const text = line
		.slice(line.indexOf(id) + id.length)
		.replace(/^[\s*`\]:.\u2013\u2014-]+/, "");
	const before = line.slice(0, line.length - text.length);
	const inBold = before.split("**").length % 2 === 0;
	const end = inBold ? /\*\*/ : /[.:;](?=\s|$)/;
	const title = text.split(end, 1)[0] ?? "";
	return short(plain(title).replace(/[.:;,]+$/, ""));
};

/** A heading as the note names it. The author's reasons are read last, as the packet's own
    Developer Context is. */
const headingName = (heading: string): string => {
	const name = short(plain(heading));
	return /^#+ Developer Context\b/.test(name)
		? `${name} (only after your own view)`
		: name;
};

/** The first `max` of `items`, and a count for the rest. */
const bounded = (items: readonly string[], max: number): string => {
	const more = items.length - max;
	const shown = items.slice(0, max).join("; ");
	return more > 0 ? `${shown}; and ${more} more` : shown;
};

/** The note on what the excerpt of the intent file at `path` leaves out. */
export const leftOutNote = (path: RepoPath, left: LeftOut): Markdown => {
	const { decisions, headings } = left;
	if (decisions.length === 0 && headings.length === 0)
		return `**Left out of this excerpt:** nothing but the frontmatter of ${code(path)}.`;
	const named = decisions.map(({ id, title }) => `${id} ${title}`.trim());
	const titles = headings.map(headingName);
	return [
		`**Left out of this excerpt** (read it in ${code(path)}, under the heading named):`,
		"",
		...(named.length
			? [
					`- ${named.length} decision(s) this slice does not cite, under Decisions: ${bounded(named, MAX_DECISIONS)}`,
				]
			: []),
		...(titles.length
			? [`- ${titles.length} section(s): ${bounded(titles, MAX_HEADINGS)}`]
			: []),
	].join("\n");
};
