// board-plans.ts — every plan `odin board`'s page speaks of, beside the board itself: each
// feature and each active flat brief of every worktree, once, and why something that may
// ask for the developer could not be read. Worktrees may share one `.odin/` or hold a copy
// each, so one copy of a feature speaks for it: the one the worktree whose branch owns it
// reads, else this worktree's, else the first found. What its proofs say of each built
// slice is asked in that same worktree (board-gates.ts).

import { type FoundFeature, type Gate, gatesOf } from "./board-gates.ts";
import type { BoardInput } from "./board-read.ts";
import type { BriefView, FeatureView } from "./status-artifacts.ts";
import type { StatusRead } from "./status-read.ts";

export type Plans = {
	readonly features: readonly FeatureView[];
	readonly briefs: readonly BriefView[];
	/** What the proofs of each built slice nobody accepted say. */
	readonly gates: readonly Gate[];
	/** One reason for each place that could not be read. */
	readonly unread: readonly string[];
};

const featuresIn = (read: StatusRead): FoundFeature[] => {
	const { features } = read.parts;
	return "status" in features
		? []
		: features.map((feature) => ({ feature, read }));
};

const ownedIn = (read: StatusRead): FoundFeature[] => {
	const { currentBy, current } = read.picked;
	return currentBy === "branch" && current ? [{ feature: current, read }] : [];
};

const briefsIn = ({ parts }: StatusRead): readonly BriefView[] =>
	"status" in parts.briefs ? [] : parts.briefs.active;

const unreadIn = ({ parts }: StatusRead): string[] =>
	[parts.features, parts.briefs].flatMap((part) =>
		"status" in part ? [part.reason] : [],
	);

/** The first of `all` for each name. */
const firstOf = <T>(all: readonly T[], nameOf: (one: T) => string): T[] => [
	...new Map([...all].reverse().map((one) => [nameOf(one), one])).values(),
];

export const plansOf = ({ self, fleet }: BoardInput): Plans => {
	const reads = [self, ...fleet.reads.flatMap((r) => r.status ?? [])];
	const found = reads.flatMap(featuresIn);
	const order = [...new Set(found.map((f) => f.feature.slug))];
	const features = firstOf(
		[...reads.flatMap(ownedIn), ...found],
		(f) => f.feature.slug,
	).toSorted(
		(a, b) => order.indexOf(a.feature.slug) - order.indexOf(b.feature.slug),
	);
	const briefs = firstOf(reads.flatMap(briefsIn), (b) => b.file);
	return {
		features: features.map((f) => f.feature),
		briefs: briefs.toSorted((a, b) => a.file.localeCompare(b.file)),
		gates: gatesOf(features),
		unread: [
			...new Set([
				...reads.flatMap(unreadIn),
				...fleet.reads.flatMap((r) => r.asked?.diagnostics ?? []),
			]),
		],
	};
};
