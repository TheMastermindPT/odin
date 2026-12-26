// waiver-gaps.ts: the missing proofs of a slice by what happened to them, for the question
// that lets the developer accept without them (waiver-text.ts, waiver-short.ts).
//
// Importable: gapsIn, gapText, headOf, isFailure, partsOf, WORST_FIRST, OLDER_ORDER, Gap, Kind.

import type { Missing } from "./next-state.ts";

const namesOf = (missing: readonly Missing[]): string =>
	missing.map((m) => m.name).join(", ");

/** What each kind of gap says: in the whole text, where `told` is what the record says
    happened, and as the head of a list. */
const GAPS = {
	unmade: {
		whole: (names: string) => `no program has seen the proof of ${names}`,
		head: "No program has seen",
	},
	untold: {
		whole: (names: string, told: string) =>
			`the proof of ${names} ran and does not tell${told}`,
		head: "Ran and does not tell",
	},
	green: {
		whole: (names: string) =>
			`the test of ${names} passes without this slice's code, so it does not show that the code works`,
		head: "Passes without this slice's code, so it does not show that the code works",
	},
	red: {
		whole: (names: string, told: string) =>
			`the test of ${names} does not pass on this slice's own commit, in a clean copy of it${told}`,
		head: "Does not pass on this slice's own commit",
	},
	mixed: {
		whole: (names: string, told: string) =>
			`some cases of the test of ${names} failed without this slice's code and none fails with it, but Odin cannot tell whether that is the slice's own red${told}`,
		head: "Red in some cases, and Odin cannot tell whether that is this slice's own red",
	},
	failed: {
		whole: (names: string) =>
			`${names.replace(/^the full suite/, "the full suite ran")} and failed`,
		head: "Ran and failed",
	},
};

export type Kind = keyof typeof GAPS;

/** The worst first: what ran and failed before what is only missing. */
export const WORST_FIRST: readonly Kind[] = [
	"failed",
	"red",
	"mixed",
	"untold",
	"green",
	"unmade",
];
export const OLDER_ORDER: readonly Kind[] = [
	"unmade",
	"untold",
	"red",
	"mixed",
	"failed",
	"green",
];

const FAILURES: ReadonlySet<Kind> = new Set([
	"failed",
	"red",
	"mixed",
	"untold",
]);

/** The kind of the gap `missing`: a proof that ran and does not tell is not one that no
    program has seen. */
const kindOf = ({ waivable, told }: Missing): Kind => {
	const kind = waivable ?? "unmade";
	return kind === "unmade" && told !== undefined ? "untold" : kind;
};

export type Gap = { readonly kind: Kind; readonly missing: readonly Missing[] };

/** True for proofs that ran and went wrong: each is named, with what happened. */
export const isFailure = ({ kind }: Gap): boolean => FAILURES.has(kind);

export const gapsIn = (
	missing: readonly Missing[],
	order: readonly Kind[],
): readonly Gap[] => {
	const kinds = Map.groupBy(missing, kindOf);
	return order.flatMap((kind) => {
		const own = kinds.get(kind);
		return own === undefined ? [] : [{ kind, missing: own }];
	});
};

/** What the developer has to know of the gap: a test that passed without the code, one that
    does not pass with it, or a suite that failed, is not one that never ran. Proofs with
    the same record are one sentence. */
export const gapText = (all: readonly Gap[], why: string): string => {
	const gaps = all.flatMap(({ kind, missing }) =>
		[...Map.groupBy(missing, ({ told }) => told)].map(([told, some]) =>
			GAPS[kind].whole(namesOf(some), told === undefined ? "" : `: ${told}`),
		),
	);
	const isUnmade = all.length === 1 && all[0]?.kind === "unmade";
	const reason = isUnmade ? "It cannot be made here" : "The reason given";
	return `${gaps.join(", and ")}. ${reason}: ${why}`;
};

export const headOf = ({ kind, missing }: Gap): string =>
	`${GAPS[kind].head} (${missing.length})`;

/** The test file and the title in the name of a test, `<path>::<title>`. */
export const partsOf = (test: string) => {
	const at = test.indexOf("::");
	return at === -1
		? { path: test, title: "" }
		: { path: test.slice(0, at), title: test.slice(at + 2) };
};
