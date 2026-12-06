// policy-at.ts: the policy a range is judged by, read as it is at a revision (W4 fix 2
// A). The Evidence Card's ratchets and migrations gates and `odin migrations` read it at
// the range's merge-base, never the working tree's, so a range cannot lower its own bar
// unseen; maturity is the stricter of the merge-base's and the head's, so a range that
// raises it is held to it at once. `.odin/config.json` not at the revision reads as
// the defaults; one that is there but cannot be read or parsed throws (git-rev.ts
// fileAt, R1).

import {
	CONFIG_PATH,
	MATURITY_LEVELS,
	type Maturity,
	type OdinConfig,
	parseOdinConfig,
} from "../skills/_shared/odin-config.mjs";
import { fileAt } from "./git-rev.ts";

/** The text of a config that says nothing: every default. */
const DEFAULTS = '{"version":1}';

/** `.odin/config.json` at `rev`, checked; the defaults when it is not there. */
export const configAt = (root: string, rev: string): OdinConfig => {
	const text = fileAt({ root, rev, path: CONFIG_PATH });
	try {
		return parseOdinConfig(text ?? DEFAULTS);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		throw new Error(`${CONFIG_PATH} at ${rev}: ${why}`);
	}
};

/** The maturity a range is judged at: the stricter of the merge-base's and the
    head's. `lowered` is why it is in doubt when the range lowers it (it is judged at
    the merge-base's), else null; `note` names both ends whenever they differ. */
export type MaturityAt = {
	readonly maturity: Maturity;
	readonly lowered: string | null;
	readonly note: string | null;
};

/** The merge-base's maturity against the head's. */
export const maturityAt = (
	root: string,
	ends: { readonly mergeBase: string; readonly head: string },
): MaturityAt => {
	const base = configAt(root, ends.mergeBase).maturity;
	const head = configAt(root, ends.head).maturity;
	const rank = (m: Maturity) => MATURITY_LEVELS.indexOf(m);
	const change = rank(head) < rank(base) ? "lowered" : "raised";
	const note =
		base === head
			? null
			: `maturity ${change} in this range: ${base} -> ${head}`;
	return {
		maturity: rank(head) > rank(base) ? head : base,
		lowered: change === "lowered" ? note : null,
		note,
	};
};
