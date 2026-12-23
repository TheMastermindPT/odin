// lane-said.ts: the lane a feature's documents say, before any candidate is measured. The
// scope document's `lane:`, the slice's `lane:` when present and its `Lane:` line must
// all say fast; a missing or unreadable one is not fast. `odin next` (next-read.ts) adds
// the lane of the range itself; `odin status` (status-read.ts) has only this.
//
// Importable: docAt, laneSaid, isSaidFast, Doc.

import { readFileSync } from "node:fs";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";

/** A markdown document read: its frontmatter fields and body; null when unreadable. */
export type Doc = {
	readonly fm: { readonly [field: string]: string };
	readonly body: string;
};

/** The document at `abs`, or null when it cannot be read. */
export const docAt = (abs: string): Doc | null => {
	try {
		return splitFrontmatter(readFileSync(abs, "utf-8").replace(/^\uFEFF/, ""));
	} catch {
		return null;
	}
};

const LANE_LINE = /^[\s>*_-]*Lane[*_]*\s*:[\s*_]*([A-Za-z]+)/m;

/** Each signal of `slice` under the scope document `scope`, as `<signal>: <lane>`. */
export const laneSaid = (scope: Doc | null, slice: Doc | null): string[] => {
	const from = [`intent lane: ${scope?.fm.lane ?? "missing"}`];
	if (slice?.fm.lane !== undefined) from.push(`slice lane: ${slice.fm.lane}`);
	const line = slice === null ? null : LANE_LINE.exec(slice.body);
	from.push(`slice Lane: line: ${line?.[1]?.toLowerCase() ?? "missing"}`);
	return from;
};

/** True when every signal says fast. */
export const isSaidFast = (from: readonly string[]): boolean =>
	from.every((f) => f.endsWith(": fast"));
