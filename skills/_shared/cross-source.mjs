// cross-source.mjs: the one owner of the `cross:<provider>/<model>` attribution a
// headless model of another provider (`odin cross`) is known by, wherever a store or
// a yield report reads it (review-yield.mjs, store.mjs). Pure.
//
// Importable: CROSS_SOURCE (the shape, any case), crossSource (the attribution of a
// provider and model, in lower case), CROSS_LENS (the deep-review store lens `X` a
// cross finding is stored under, with its attribution as `source`).

/** The deep-review store lens of a cross-model finding: one letter, like I/Q/S/G. */
export const CROSS_LENS = "X";

/** `cross:<provider>/<model>`: a provider with no slash or space, then a model. */
export const CROSS_SOURCE = /^cross:[^\s/]+\/\S+$/i;

/** The source `cross:<provider>/<model>` names, in lower case. */
export const crossSource = (provider, model) =>
	`cross:${provider}/${model}`.toLowerCase();
