// table-cases.ts: what a red run says of the cases of a `mixed` test (reprove-cases.mjs
// reads them), as `odin reprove-red` prints it, the proof record keeps it (proof-log.ts) and
// `odin proof show`, `odin next` and `odin accept` tell it: which cases were red at the base
// and with what failure, so that a person sees when an old row was red by chance.
//
//   - `red_cases` alone: they are the test's red, the other cases passed (but for
//     `unsure_cases`, which failed too and may be another test's);
//   - with `mixed_why`: they do not count, and why. When its commit side is green the
//     developer may accept it all the same (MIXED_GREEN, next-state.ts).
//
// Importable (pure): casesOf, casesIn, casesSaid, mixedState, isRedInCases, MIXED_GREEN,
// UNREAD_MIXED, Cases.

import type { NamedTest } from "../skills/_shared/reprove-red.mjs";

type Case = { readonly id: string; readonly reason: string | null };

/** The fields of a `mixed` test at the base; none on any other test, and none on a line
    from before Odin read the cases. */
export type Cases = {
	readonly cases_total?: number;
	readonly red_cases?: readonly Case[];
	readonly unsure_cases?: readonly Case[];
	readonly mixed_why?: string;
};

const caseOf = ({
	id,
	reason,
}: {
	readonly id: string;
	readonly reason?: string;
}): Case => ({ id, reason: reason ?? null });

/** The fields of a named test of a run. */
export const casesOf = ({ split }: NamedTest): Cases =>
	split === undefined
		? {}
		: {
				cases_total: split.total,
				red_cases: split.red.map(caseOf),
				...(split.unsure.length === 0
					? {}
					: { unsure_cases: split.unsure.map(caseOf) }),
				...(split.why === null ? {} : { mixed_why: split.why }),
			};

const FIELDS = [
	"cases_total",
	"red_cases",
	"unsure_cases",
	"mixed_why",
] as const satisfies readonly (keyof Cases)[];

/** Only the fields of `test` that say something of its cases. */
export const casesIn = (test: Cases): Cases =>
	Object.fromEntries(
		FIELDS.filter((field) => test[field] !== undefined).map((field) => [
			field,
			test[field],
		]),
	);

/** True when the red cases of a `mixed` test count as its red. */
export const isRedInCases = ({ red_cases: red = [], mixed_why }: Cases) =>
	red.length > 0 && mixed_why === undefined;

const SHOWN = 3;
const REASON_MAX = 120;

const cut = (text: string): string =>
	text.length > REASON_MAX ? `${text.slice(0, REASON_MAX)}...` : text;

/** Each of `cases` without its file, with its failure's first line. */
const listed = (cases: readonly Case[]): string => {
	const more = cases.length - SHOWN;
	const named = cases.slice(0, SHOWN).map(({ id, reason }) => {
		const name = id.slice(id.indexOf("::") + 2);
		return reason === null ? name : `${name} (${cut(reason)})`;
	});
	return `${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
};

/** `red in 1 of 3 cases: <case> (<failure>)`, or null for a test with no red case. */
export const casesSaid = (test: Cases): string | null => {
	const {
		cases_total: total,
		red_cases: red = [],
		unsure_cases: unsure = [],
	} = test;
	if (red.length === 0) return null;
	const doubted =
		unsure.length === 0
			? ""
			: `; failed too, but may be another test's: ${listed(unsure)}`;
	return `red in ${red.length} of ${total ?? red.length} cases: ${listed(red)}${doubted}`;
};

const MIXED = "not-red (mixed";
/** The state of a `mixed` red on a line from before Odin read the cases: the same run now
    tells more. */
export const UNREAD_MIXED = `${MIXED})`;
/** How the state of a `mixed` red starts that does not count while its red cases pass on
    the commit and no case fails there. */
export const MIXED_GREEN = `${MIXED}, green on the commit: `;

/** The state of a `mixed` red whose cases do not count: `onCommit` is what the run on the
    commit says, `isGreen` whether no case fails there. */
export const mixedState = (
	test: Cases,
	{ isGreen, onCommit }: { isGreen: boolean; onCommit: string | null },
): string => {
	const parts = [casesSaid(test), onCommit, test.mixed_why ?? null].filter(
		(part) => part !== null,
	);
	if (parts.length === 0) return UNREAD_MIXED;
	return `${isGreen ? MIXED_GREEN : `${MIXED}: `}${parts.join("; ")})`;
};
