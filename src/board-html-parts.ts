// board-html-parts.ts — the building blocks of `odin board`'s HTML page: the one escape,
// the `h` template that applies it to EVERY interpolated value (only an already-built
// `Html` passes through as markup), the five status rings, and the pieces every section
// is made of: a section with its head, an expandable item row with its right label and
// technical drawer, a status dot, counted words, the commit list and the page shell.
// Nothing here makes a link. A value is always its own element (a `<span>`, `<strong>`,
// ...), never run into the template's words, so every visible value can be traced.

import type { BoardRow } from "./board-read.ts";
import type { MapItem } from "./map-file.ts";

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

export const CHEV = h`<svg class="chev" viewBox="0 0 10 10" aria-hidden="true"><path d="M3 1.5L7 5L3 8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

export type Status = MapItem["status"];

/** The five status rings: dashed (todo), half (doing), three quarters (review), a bar
    (blocked), a check (done). */
export const RING: { readonly [S in Status]: Html } = {
	todo: h`<svg class="ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="var(--odin-todo)" stroke-width="1.5" stroke-dasharray="2.2 2"/></svg>`,
	doing: h`<svg class="ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="var(--odin-doing)" stroke-width="1.5"/><path d="M8 2 A6 6 0 0 1 8 14 Z" fill="var(--odin-doing)"/></svg>`,
	review: h`<svg class="ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="var(--odin-review)" stroke-width="1.5"/><path d="M8 2 A6 6 0 1 1 2 8 L8 8 Z" fill="var(--odin-review)"/></svg>`,
	blocked: h`<svg class="ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6" fill="none" stroke="var(--odin-blocked)" stroke-width="1.5"/><line x1="5" y1="8" x2="11" y2="8" stroke="var(--odin-blocked)" stroke-width="1.6" stroke-linecap="round"/></svg>`,
	done: h`<svg class="ring" viewBox="0 0 16 16" aria-hidden="true"><circle cx="8" cy="8" r="6.5" fill="var(--odin-done)"/><path d="M5.2 8.2L7.1 10.1L11 6" fill="none" stroke="#ffffff" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};

export const mono = (value: string | number): Html =>
	h`<span class="mono">${value}</span>`;

export const span = (value: string | number): Html => h`<span>${value}</span>`;

export const strong = (value: string | number | Html): Html =>
	h`<strong>${value}</strong>`;

/** `n` and its noun: `1 step`, `2 steps` (the count its own element). */
export const plural = (n: number, one: string, many = `${one}s`): Html =>
	h`<span>${n}</span> ${n === 1 ? one : many}`;

export const verb = (n: number, one: string, many: string): string =>
	n === 1 ? one : many;

/** A `dt`/`dd` pair; `cls` is one of the template's own classes. */
export const pair = (term: string, value: Html, cls = ""): Html =>
	cls === ""
		? h`<dt>${term}</dt><dd>${value}</dd>`
		: h`<dt>${term}</dt><dd class="${cls}">${value}</dd>`;

export const drawer = (pairs: readonly Html[]): Html =>
	h`<dl class="drawer">${pairs}</dl>`;

/** A right label's colour: the template's own classes, `muted` for none. */
export type Tone = "warn" | "err" | "review" | "ok" | "muted";

export const label = (tone: Tone, text: string | Html): Html =>
	tone === "muted"
		? h`<span class="item-right">${text}</span>`
		: h`<span class="item-right ${tone}">${text}</span>`;

/** A status dot in one of the five status colours. */
export const dot = (status: Status): Html =>
	h`<span class="dot" style="background:var(--odin-${status})"></span>`;

/** One expandable row: its ring or dot, its sentence, its right label, its drawer. */
export const itemRow = (
	lead: Html,
	sentence: Html,
	right: Html,
	details: Html,
): Html =>
	h`<details class="item"><summary><span class="item-left">${lead}<span class="sentence">${sentence}</span></span>
${right}</summary>${details}</details>`;

/** A section titled `title` (also its label), its right `meta`, then `body`. */
export const section = (
	title: string,
	meta: Html,
	body: Html,
	tone: "" | "is-action" | "is-err" = "",
): Html => {
	const cls = tone === "" ? "section-title" : `section-title ${tone}`;
	return h`<section class="section" aria-label="${title}"><div class="section-head"><span class="${cls}">${title}</span>
<span class="section-meta">${meta}</span></div>
${body}</section>
`;
};

export const commitsOf = (commits: BoardRow["commits"]): Html => {
	if (commits === null) return NOTHING;
	if (commits.length === 0)
		return h`<ul class="commits"><li><span class="c-msg">no commits</span></li></ul>`;
	const items = commits.map(
		(c) =>
			h`<li><span class="c-sha">${c.sha.slice(0, 7)}</span><span class="c-msg">${c.subject}</span></li>`,
	);
	return h`<ul class="commits">${items}</ul>`;
};

/** The whole page around `body`, titled `title`. */
export const page = (title: string, css: string, body: Html): string =>
	`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>odin board: ${esc(title)}</title>
<style>${css}</style>
</head>
<body>
<main class="board">
${body.html}</main>
</body>
</html>
`;
