// night-asks.ts: what the developer can answer before they sleep, and what each answer
// unblocks: what a feature stands still for, a built slice that the night goes past without
// its acceptance, and a contract that waits for its approval.
//
// Importable: asksOf, askLines, Ask, ASK_SCHEMA.

import { schema } from "./contract.ts";
import {
	type FeatureView,
	isApproved,
	isSliceFinished,
	isTrial,
	type SliceView,
	stoodCommit,
} from "./status-artifacts.ts";
import { approvalOwed } from "./status-next.ts";

export type Ask = {
	readonly feature: string;
	/** What to answer. */
	readonly what: string;
	/** What that unblocks. */
	readonly unblocks: string;
};

export const ASK_SCHEMA = schema.object({
	feature: schema.string(),
	what: schema.string(),
	unblocks: schema.string(),
});

/** Whether a yes to `file` is all that it waits for. */
const waitsForYes = (file: NonNullable<FeatureView["intent"]>): boolean =>
	!["draft", null].includes(approvalOwed(file)) &&
	file.contract_faults === undefined;

/** Whether the night goes past `slice`, built and not accepted. */
const isUnseen = (slice: SliceView): boolean =>
	isApproved(slice.approval) &&
	!isSliceFinished(slice) &&
	stoodCommit(slice) === null;

const GOES_ON = "the feature can go on";

/** What the developer can answer now about `feature`. `past` are the slices before the step
    that goes on, `trials` the ids of those that may be built as trials, and `stop` is the
    state of `odin run` when the feature stands still for the developer. */
export const asksOf = (
	{ slug: feature, intent, slices }: FeatureView,
	{
		past = [],
		trials = [],
		stop = null,
	}: {
		readonly past?: readonly SliceView[];
		readonly trials?: readonly string[];
		readonly stop?: string | null;
	},
): readonly Ask[] => {
	const ask = (what: string, unblocks: string): Ask => ({
		...{ feature, what, unblocks },
	});
	const toApprove = [
		...(intent !== null && waitsForYes(intent)
			? [ask("approve its intent", GOES_ON)]
			: []),
		...slices.filter(waitsForYes).map((slice) => {
			const isTried = isTrial(slice) || trials.includes(slice.id);
			return ask(
				`approve the contract of ${slice.id}`,
				isTried ? "it is no trial any more" : "it can be built",
			);
		}),
	];
	const isNamed = /approve$/.test(stop ?? "") && toApprove.length > 0;
	return [
		...(stop === null || isNamed
			? []
			: [ask("answer what it waits for, told above", GOES_ON)]),
		...past
			.filter(isUnseen)
			.map(({ id }) =>
				ask(
					`accept the result of ${id}`,
					"the night builds on a result that you have seen",
				),
			),
		...toApprove,
	];
};

/** The same for the developer; nothing when nothing waits. */
export const askLines = (asks: readonly Ask[]): readonly string[] =>
	asks.length === 0
		? []
		: [
				"Before you sleep, you can answer:",
				...asks.map(
					(one) => `- ${one.feature}: ${one.what}; then ${one.unblocks}`,
				),
			];
