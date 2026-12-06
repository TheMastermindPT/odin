// review-signals.mjs: the one owner of the signal modes a deep-review records (G1).
// review-signal.mjs picks one; store.mjs accepts only these in a review's frontmatter.
//
// Importable: REVIEW_SIGNALS.

/** The signal modes a review records. */
export const REVIEW_SIGNALS = Object.freeze(["high", "normal"]);
