// status-decisions-text.ts: the texts of a decision record as `odin status` may print them:
// on one line, short, and redacted when a secret rule or a term of ODIN_PRIVATE_TERMS hits
// (what `odin decide` checks when it writes; a record can be edited, and a term added,
// later). When the terms cannot be read no text is printed at all.

import {
	privateTermPattern,
	privateTerms,
} from "../skills/_shared/odin-issue.mjs";
import { lineRuleIds } from "../skills/_shared/secret-rules.mjs";
import { short } from "./decision-log.ts";

export type Cleaner = {
	readonly text: (text: string) => string;
	/** A path with all after its first `kept` characters redacted when a rule hits that. */
	readonly path: (path: string, kept: number) => string;
	/** Why every text is hidden, or null. */
	readonly problem: string | null;
};

const HIDDEN = "[hidden: private terms unreadable]";

/** `text` when no rule hits one of its lines, or all of them as one line. */
const redacted = (text: string, terms: readonly RegExp[]): string => {
	const lines = [...text.split(/\r?\n/), text.replace(/\s+/g, " ")];
	const [rule] = lines.flatMap((line) => lineRuleIds(line, terms));
	return rule === undefined ? text : `[redacted: ${rule}]`;
};

const cleanerOf = (
	clean: (text: string) => string,
	problem: string | null,
): Cleaner => ({
	text: (text) => short(clean(text)),
	path: (path, kept) => `${path.slice(0, kept)}${clean(path.slice(kept))}`,
	problem,
});

/** The cleaner for the private terms as they are now. */
export const makeCleaner = (): Cleaner => {
	try {
		const terms = privateTerms().map(privateTermPattern);
		return cleanerOf((text) => redacted(text, terms), null);
	} catch {
		return cleanerOf(
			() => HIDDEN,
			"decisions: their texts are hidden: the ODIN_PRIVATE_TERMS file cannot be read",
		);
	}
};
