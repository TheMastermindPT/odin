// recall-anchors.mjs: the one rule for recall anchors, shared by grade-artifact.mjs
// (checks.recall) and table-rows.mjs (checks.table_rows recall).
//
// A ground-truth item may carry `anchors: [string]`: symbols, fields or values from the
// defect. With anchors, the finding that cites the item's place must also name at least
// one anchor in its own text, citations cut out. Matching is case-sensitive, on whole
// tokens: `maxAllowed` does not match `maxallowed` or `maxAllowedX`. Without anchors the
// place alone recalls the item, and the grade marks it `recall: location-only`.
//
// Importable: ANCHORED, LOCATION_ONLY, hasAnchors, namesAnchor, withoutCites,
// recallMark.

import { escapeRegExp } from "../../skills/_shared/test-titles.mjs";

export const ANCHORED = "anchored";
export const LOCATION_ONLY = "location-only";

/** True when `item` lists at least one non-empty anchor. */
export const hasAnchors = (item) =>
	Array.isArray(item.anchors) && item.anchors.some(Boolean);

/** True when `text` names one of `anchors` as a whole, case-sensitive token. */
export const namesAnchor = (text, anchors) =>
	anchors
		.filter(Boolean)
		.some((a) =>
			new RegExp(`(?<![\\w$])${escapeRegExp(a)}(?![\\w$])`).test(text),
		);

/** `text` with every citation `cites(text)` finds cut out, so an anchor never
    matches only a cited file's name. */
export const withoutCites = (text, cites) =>
	cites(text).reduce((rest, cite) => rest.replace(cite.raw, ""), text);

/** The `recall` field and the evidence suffix for an item graded `anchored` or
    `location-only`. */
export const recallMark = (anchored) =>
	anchored
		? { recall: ANCHORED, note: "" }
		: { recall: LOCATION_ONLY, note: " [recall: location-only]" };
