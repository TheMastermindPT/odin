// run-usage.ts: the tokens a turn of `odin run` used, from the `usage` of the `result`
// event that ends it (run-watch.ts): input, output and cache write together, and the
// cache reads apart, since they cost far less and would make the count look larger.
// A turn whose result gives none is unknown, never 0. The feature's total adds the known
// tokens of every turn in the run log (run-log.ts) whose step is of the same feature.
//
// Importable: tokensOf, amountOf, usageLine, featureTokens, Usage.

import { readFileSync } from "node:fs";

const FIELDS = [
	"input_tokens",
	"output_tokens",
	"cache_creation_input_tokens",
] as const;
const CACHED = "cache_read_input_tokens";

/** The tokens of a turn, and its cache reads; null when not given. */
export type Usage = { readonly tokens: number; readonly cached: number | null };

const isCount = (value: unknown): value is number =>
	typeof value === "number" && Number.isFinite(value) && value >= 0;

/** The tokens in a result's `usage`; null when it gives none. */
export const tokensOf = (usage: unknown): Usage | null => {
	const given = Object(usage) as { readonly [field: string]: unknown };
	const counts = FIELDS.map((field) => given[field]).filter(isCount);
	const cached = isCount(given[CACHED]) ? given[CACHED] : null;
	if (counts.length === 0 && cached === null) return null;
	return { tokens: counts.reduce((sum, n) => sum + n, 0), cached };
};

/** `950`, `182k`, `1.4M`. */
export const amountOf = (tokens: number): string => {
	if (tokens < 1_000) return String(Math.round(tokens));
	if (tokens < 999_500) return `${Math.round(tokens / 1_000)}k`;
	return `${Number((tokens / 1_000_000).toFixed(1))}M`;
};

/** The line said at the end of a turn. */
export const usageLine = (
	turn: Usage | null,
	feature: number | null,
): string => {
	if (turn !== null) {
		const { tokens, cached } = turn;
		const reads = cached === null ? "" : ` (${amountOf(cached)} cached)`;
		return `used ${amountOf(tokens)} tokens this turn${reads}, ${amountOf(feature ?? tokens)} for this feature`;
	}
	return feature === null
		? "usage unknown"
		: `usage unknown for this turn, ${amountOf(feature)} for this feature so far`;
};

type Line = { readonly [field: string]: unknown };

const lineOf = (text: string): Line => {
	try {
		return Object(JSON.parse(text)) as Line;
	} catch {
		return {};
	}
};

const linesOf = (file: string): readonly Line[] => {
	try {
		return readFileSync(file, "utf-8").split("\n").map(lineOf);
	} catch {
		return [];
	}
};

const featureOf = (label: unknown): string => String(label).split(" ")[0] ?? "";

/** The known tokens of the feature of `label` in the run log `file`; null when none is
    known. */
export const featureTokens = (file: string, label: string): number | null => {
	const feature = featureOf(label);
	const ofFeature = new Set<unknown>();
	let total: number | null = null;
	for (const line of linesOf(file)) {
		if (line.event === "starting" && featureOf(line.label) === feature)
			ofFeature.add(line.id);
		if (ofFeature.has(line.id) && isCount(line.tokens))
			total = (total ?? 0) + line.tokens;
	}
	return total;
};
