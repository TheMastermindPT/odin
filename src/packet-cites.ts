// packet-cites.ts — the decision ids a slice's text cites: each id it names, and every
// id a range covers. A range has two ends with one prefix (`D1 to D3`, `D1 through D3`,
// `D1-D3`, `D1..D3`, an en dash for the hyphen, each end in backticks or bold or not),
// or a bare number as its end when no space is in it (`D1-3`). An end with a letter
// (`D3a`), another prefix (`E2`) or a longer run (`D1-3-4`, `D3.R1`) is not a range. A
// descending one, or one over MAX_RANGE ids, is reported and cites its own ends only.

import type { Markdown } from "./packet-types.ts";

const MAX_RANGE = 100;
const START = String.raw`(?<![\w.-])([A-Z]{1,4}-?)(\d+)`;
const STOP = String.raw`(?!\w|[-.\u2013]+[A-Z]*\d)`;
const DASH = String.raw`(?:-|\u2013|\.{2,3})`;
const FULL = new RegExp(
	`${START}[\`*]*(?:\\s+(?:to|through)\\s+|[ \\t]*${DASH}[ \\t]*)[\`*]*\\1(\\d+)${STOP}`,
	"g",
);
const SHORT = new RegExp(`${START}${DASH}(\\d+)${STOP}`, "g");

type Range = {
	readonly text: string;
	readonly prefix: string;
	readonly from: number;
	readonly to: number;
};

const rangesOf = (text: Markdown): Range[] =>
	[FULL, SHORT].flatMap((pattern) =>
		[...text.matchAll(pattern)].map(([whole, prefix = "", from, to]) => ({
			text: whole,
			prefix,
			from: Number(from),
			to: Number(to),
		})),
	);

const isSane = ({ from, to }: Range): boolean =>
	to >= from && to - from < MAX_RANGE;

/** True for either end of the range, and for what lies between them in a sane one. */
const covers = (range: Range, n: number): boolean => {
	const { from, to } = range;
	return n === from || n === to || (isSane(range) && from < n && n < to);
};

export type CitedIds = {
	readonly cites: (id: string) => boolean;
	/** The ranges not expanded, as written. */
	readonly skipped: readonly string[];
};

/** The decision ids `text` cites. */
export const citedIds = (text: Markdown): CitedIds => {
	const ranges = rangesOf(text);
	const inRange = (id: string): boolean => {
		const [, prefix, digits] = /^([A-Z]+-?)(\d+)$/.exec(id) ?? [];
		const n = Number(digits);
		return ranges.some((r) => r.prefix === prefix && covers(r, n));
	};
	return {
		cites: (id) => new RegExp(`\\b${id}\\b`).test(text) || inRange(id),
		skipped: ranges.filter((r) => !isSane(r)).map((r) => r.text),
	};
};
