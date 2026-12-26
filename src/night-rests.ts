// night-rests.ts: whether a slice may be built on one for which the night took a choice
// without the developer (night-choices.ts). It may not when that slice would have to be done
// again if they turned the choice round: the shape of stored data, a name or rule that other
// slices use, a promise across screens. The session that takes a choice says it
// (`--rests-above`, night-took.ts), and what nobody said counts as resting. The readers of
// the contract say the same of what it leaves open (run-contract-read.ts); the stricter of
// the two counts (run-shift.ts).
//
// Importable: whyNoneAbove.

import { type Choice, readChoices } from "./night-choices.ts";
import type { AbsPath } from "./packet-types.ts";

/** A product choice rests above unless its session said no, any other when it said yes. */
const restsAbove = ({ kind, rests_above }: Choice): boolean =>
	rests_above ?? kind === "product";

/** Whether the choice holds the slices above back: one that they turned round does whatever
    it is, until it is settled, and one that they kept never. */
const isHolding = (choice: Choice): boolean =>
	choice.ruling === null ? restsAbove(choice) : choice.ruling.ruled !== "keep";

const whyOf = ({ n, ruling, rests_above }: Choice): string => {
	if (ruling !== null) return `the developer turned the choice #${n} round`;
	return rests_above === undefined
		? `nobody said whether slices above rest on the choice #${n}, so they may`
		: `slices above rest on the choice #${n}, which waits for the developer`;
};

type Of = Pick<Choice, "feature" | "slice"> & {
	/** The ids of the slices of the feature. */
	readonly known: readonly string[];
};

/** Why no slice is built on the one with the id `slice`, by what the night took for it;
    null for nothing. A file that cannot be read counts, and so does a choice for a slice
    that is none of the `known` ones. */
export const whyNoneAbove = (
	common: AbsPath,
	{ feature, slice, known }: Of,
): string | null => {
	const { choices, problems } = readChoices(common);
	const [problem] = problems;
	if (problem !== undefined)
		return `a choice of the night cannot be read (${problem})`;
	const found = choices
		.filter((one) => one.feature === feature)
		.filter((one) => one.slice === slice || !known.includes(one.slice))
		.find(isHolding);
	return found === undefined ? null : whyOf(found);
};
