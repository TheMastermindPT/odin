// external-source.mjs: the one owner of the `external:<author>` attribution an
// external PR review bot finding is known by, wherever a store or a yield report
// reads it (review-yield.mjs, store.mjs). Pure.
//
// Importable: EXTERNAL_LENS (the deep-review store lens `E` an external bot finding
// is stored under, with its attribution as `source`), EXTERNAL_SOURCE (the shape,
// any case), externalSource (normalizes an author login into `external:<author>`).

/** The deep-review store lens of an external PR review bot finding: one letter, like I/Q/S/G/X. */
export const EXTERNAL_LENS = "E";

/** `external:<author>`: normalized external bot attribution, never bare `cr`. */
export const EXTERNAL_SOURCE = /^external:[a-z0-9][a-z0-9._-]*$/i;

/** Normalize an external PR review bot author into `external:<author>`, in lower case. */
export const externalSource = (author) => {
	const normalized = String(author ?? "")
		.trim()
		.replace(/\[bot\]$/i, "")
		.toLowerCase();
	const source = `external:${normalized}`;
	if (!EXTERNAL_SOURCE.test(source)) {
		throw new Error(
			`invalid external review author: ${JSON.stringify(author)}`,
		);
	}
	return source;
};
