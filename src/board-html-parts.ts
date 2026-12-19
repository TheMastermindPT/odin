// board-html-parts.ts — the building blocks of `odin board`'s HTML page: the one escape,
// the `h` template that applies it to EVERY interpolated value (only an already-built
// `Html` passes through as markup), names, counted words, clock times, the moons and the page shell.
// Nothing here makes a link. A value is always its own element (a `<span>`, `<bdi>`,
// ...), never run into the template's words, so every visible value can be traced.

/** Markup that is safe to place as is: built by `h`, never from a raw value. */
export type Html = { readonly html: string };

type Part = string | number | Html | readonly Html[];

const ENTITIES: { readonly [char: string]: string } = {
	"&": "&amp;",
	"<": "&lt;",
	">": "&gt;",
	'"': "&quot;",
	"'": "&#39;",
};

/** `value` as HTML text: `& < > " '` escaped, safe in text and in quoted attributes. */
const esc = (value: string | number): string =>
	String(value).replace(/[&<>"']/g, (char) => ENTITIES[char] ?? char);

const partOf = (value: Part): string => {
	if (typeof value === "string" || typeof value === "number") return esc(value);
	if ("html" in value) return value.html;
	return value.map((v) => v.html).join("");
};

/** A template whose every interpolation is escaped, unless it is already `Html`. */
export const h = (
	strings: TemplateStringsArray,
	...values: readonly Part[]
): Html => ({
	html: strings.reduce((out, text, i) => {
		const value = values[i - 1];
		return out + (value === undefined ? "" : partOf(value)) + text;
	}, ""),
});

export const NOTHING: Html = { html: "" };

/** `parts` with `sep` between them. */
export const joined = (parts: readonly Html[], sep = ", "): Html =>
	h`${parts.flatMap((p, i) => (i === 0 ? [p] : [h`${sep}`, p]))}`;

/** `parts` as a sentence says them: `A`, `A and B`, `A, B and C`; past three, the
    first three and how many more. */
export const listed = (parts: readonly Html[]): Html => {
	if (parts.length > 3)
		return h`${joined(parts.slice(0, 3))} and <span>${parts.length - 3}</span> more`;
	const last = parts.slice(-1);
	const before = parts.slice(0, -1);
	return before.length === 0 ? h`${last}` : h`${joined(before)} and ${last}`;
};

export const mono = (value: string | number): Html =>
	h`<span class="mono">${value}</span>`;

export const span = (value: string | number): Html => h`<span>${value}</span>`;

/** The letters the embedded fonts hold (the cmap of the files in board-assets/). */
const IN_FONTS =
	/^[\x20-\x7e\xa0-\xff\u0131\u0152\u0153\u2013\u2014\u2018-\u201a\u201c-\u201e\u2022\u2026\u2039\u203a\u20ac\u2212]*$/;

/** A name someone wrote, kept apart from the text around it (`bdi`: right-to-left names
    stay whole). One with a letter the embedded fonts lack is set whole in the system's
    own font, never half in each. */
export const named = (value: string): Html =>
	IN_FONTS.test(value)
		? h`<bdi>${value}</bdi>`
		: h`<bdi class="sys">${value}</bdi>`;

export const idOf = (id: string): Html => h`<span class="id">${id}</span>`;

/** `n` and its noun: `1 step`, `2 steps` (the count its own element). */
export const plural = (n: number, one: string, many = `${one}s`): Html =>
	h`<span>${n}</span> ${n === 1 ? one : many}`;

const MONTHS = [
	"January",
	"February",
	"March",
	"April",
	"May",
	"June",
	"July",
	"August",
	"September",
	"October",
	"November",
	"December",
] as const;

const two = (n: number): string => String(n).padStart(2, "0");

/** `at` as a date and a clock time of this computer: the page never refreshes, so it
    never says how long ago. The year is left out when `hasYear` is false. */
export const clock = (at: number, hasYear = true): Html => {
	const d = new Date(at);
	const text = `${d.getDate()} ${MONTHS[d.getMonth()]}${hasYear ? ` ${d.getFullYear()}` : ""} at ${two(d.getHours())}:${two(d.getMinutes())}`;
	return h`<time datetime="${d.toISOString()}">${text}</time>`;
};

/** A `dt`/`dd` pair of the technical part. */
export const pair = (term: string, value: Html): Html =>
	h`<dt>${term}</dt><dd>${value}</dd>`;

/** A section titled `title`, with a quiet `note` beside the title. */
export const section = (title: string, note: Html, body: Html): Html => {
	const small = note.html === "" ? NOTHING : h` <small>${note}</small>`;
	return h`<section><h2>${title}${small}</h2>
${body}</section>
`;
};

/** A moon whose right part is lit, `lit` of 1. Drawn for the eye only: the words beside
    it always say the same. */
export const moon = (lit: number): Html => {
	const bulge = (Math.abs(1 - 2 * lit) * 10).toFixed(2);
	const inner = lit < 0.5 ? 0 : 1;
	const arc = h`<path class="lit" d="M0-10A10 10 0 0 1 0 10A${bulge} 10 0 0 ${inner} 0-10Z"/>`;
	const full = h`<circle class="lit" r="10"/>`;
	const part = lit <= 0 ? NOTHING : lit >= 1 ? full : arc;
	return h`<svg class="moon" viewBox="-11 -11 22 22" aria-hidden="true"><circle class="dark" r="10"/>${part}</svg>`;
};

/** The small moon of a list row: empty, or full when `finished`. */
export const dot = (finished: boolean): Html =>
	finished
		? h`<span class="dot full" aria-hidden="true"></span>`
		: h`<span class="dot" aria-hidden="true"></span>`;

/** The whole page around `body`, titled `title`. */
export const page = (title: string, css: string, body: Html): string =>
	`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:">
<title>${esc(title)}</title>
<style>${css}</style>
</head>
<body>
${body.html}</body>
</html>
`;
