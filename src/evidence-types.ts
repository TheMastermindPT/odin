// evidence-types.ts — the gate states of the Evidence Card (`odin evidence`) and how
// several of them fold into one. Every gate is one of: passed, failed,
// `uncertain (<why>)`, `not run (<why>)`, `stale (<sha>)` or `broken (<why>)`.

export const GATE_STATES = [
	"passed",
	"failed",
	"broken",
	"uncertain",
	"stale",
	"not run",
] as const;
export type GateState = (typeof GATE_STATES)[number];

/** One gate's outcome: `why` is the parenthesised reason (the sha for stale). */
export type Outcome = {
	readonly state: GateState;
	readonly why: string | null;
};

export type Gate = Outcome & {
	readonly name: string;
	/** A short machine-made note for the table (counts, lane), or null. */
	readonly detail: string | null;
};

export const outcome = (
	state: GateState,
	why: string | null = null,
): Outcome => ({
	state,
	why,
});

export const PASSED = outcome("passed");

/** `uncertain (why)`, `stale (sha)`, or the bare state. */
export const labelOf = ({ state, why }: Outcome): string =>
	why === null ? state : `${state} (${why})`;

// Worst first: a fold keeps the worst state, the first one met on a tie.
const RANK: { readonly [state in GateState]: number } = {
	broken: 5,
	failed: 4,
	uncertain: 3,
	stale: 2,
	"not run": 1,
	passed: 0,
};

/** The worst of `outcomes` (the first on a tie), or `empty` when there is none. */
export const worstOf = (
	outcomes: readonly Outcome[],
	empty: Outcome,
): Outcome =>
	outcomes.reduce<Outcome | null>(
		(worst, next) =>
			worst === null || RANK[next.state] > RANK[worst.state] ? next : worst,
		null,
	) ?? empty;

/** The message of a thrown value, first line only. */
export const messageOf = (error: unknown): string =>
	(error instanceof Error ? error.message : String(error)).split("\n")[0] ??
	"unknown error";
