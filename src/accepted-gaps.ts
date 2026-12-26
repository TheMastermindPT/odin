// accepted-gaps.ts: the proofs that an accepted slice stands without, for `odin status`,
// `odin next` once the slices are done and the Evidence Card: how many, which and why.
//   - The acceptance record says it itself (`unproven`: the proofs and the reason) when the
//     developer accepted them as missing.
//   - A record without that says nothing, as those from before `odin accept` asked for the
//     proofs. Then the proof record is looked at: a behaviour that owes a red or a pin and
//     has none proven, at the accepted commit or any other, is named with the state of its
//     newest run there, or `no run`.
// Nothing is guessed: a contract with no line at all in the proof record, and a behaviour
// whose Test line names a whole file, tell nothing. It is told and never asked again: the
// developer accepted the slice. So the lines are read here and not through proof-read.ts,
// which adds what it finds to the developer's next question.
//
// Importable: unprovenText, acceptedGaps, acceptedLine.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Unproven } from "../skills/_shared/acceptance.mjs";
import {
	type ContractBehavior,
	contractSections,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { fixRoundsIn } from "./acceptance-fixes.ts";
import type { AbsPath } from "./packet-types.ts";
import {
	PROVEN,
	type ProofRecord,
	readShards,
	testState,
} from "./proof-show.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";

/** A slice and what it was accepted without, in words. */
type Gap = { readonly id: string; readonly text: string };

/** The repository, and the home of its `.odin/`. */
type Place = { readonly root: AbsPath; readonly home: AbsPath };

const counted = (n: number): string => `${n} proof${n === 1 ? "" : "s"}`;

/** What the acceptance record itself says is missing. */
export const unprovenText = ({ proofs, reason }: Unproven): string =>
	`without proof of ${proofs.join(", ")}: ${reason} (${counted(proofs.length)})`;

/** The states of the runs of a behaviour's tests in `lines`, the newest last. */
const statesOf = (
	lines: readonly ProofRecord[],
	{ id, tests }: ContractBehavior,
) => {
	const titled = new Set(tests.map(({ path, title }) => `${path}::${title}`));
	return lines.flatMap((line) =>
		line.tests
			.filter((test) => test.behaviour === id || titled.has(test.id))
			.map((test) => ({
				commit: line.commit,
				state: testState(line, test).text,
			})),
	);
};

/** `<behaviour> (<kind>: <state>)` for a behaviour whose proof is not on record, else
    nothing. */
const missingIn = (
	lines: readonly ProofRecord[],
	commit: string,
	one: ContractBehavior,
): string[] => {
	if (one.pin && !one.refactorPin) return [];
	const own = statesOf(lines, one);
	if (own.some(({ state }) => state === PROVEN.text)) return [];
	const isWhole = one.tests.some(({ title }) => title === undefined);
	if (own.length === 0 && isWhole) return [];
	const here = own.findLast((run) => run.commit === commit);
	const kind = one.refactorPin ? "pin" : "red";
	return [`${one.id} (${kind}: ${here ? shortState(here.state) : "no run"})`];
};

/** The state without a longer why, which may hold a path of this computer: the card is
    public. */
const shortState = (state: string): string =>
	/^[\w-]+(?: \([\w-]+\))?/.exec(state)?.[0] ?? state;

/** The proofs of the slice's own contracts, its fix rounds aside, that are not on record
    in `lines`, oldest first. */
const notOnRecord = (
	text: string,
	commit: string,
	lines: readonly ProofRecord[],
): string[] => {
	const rounds = new Set(fixRoundsIn(text).map(({ id }) => id));
	return contractSections(text)
		.filter(({ id }) => !rounds.has(id))
		.flatMap(({ id }) => {
			const own = lines.filter(({ slice }) => slice === id);
			if (own.length === 0) return [];
			return parseTestContract(text, id)
				.behaviors.flatMap((one) => missingIn(own, commit, one))
				.map((name) => `${id} ${name}`);
		});
};

/** The proof lines of a feature, oldest first, and what of the record cannot be read. */
const linesOf = (root: AbsPath, feature: string) => {
	const { problems, lost, shards } = readShards(root);
	const lines = shards
		.flatMap((shard) => shard.lines)
		.filter((line) => line.feature === feature)
		.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
	const torn = shards.flatMap(({ badLines }) => badLines);
	return { lines, bad: [...problems, ...[...lost, ...torn].map((b) => b.why)] };
};

const gapOf = (
	{ root, home }: Place,
	{ slug }: FeatureView,
	{ file, acceptance }: SliceView,
): string | null => {
	if (acceptance === undefined) return null;
	if ("unproven" in acceptance && acceptance.unproven !== undefined)
		return unprovenText(acceptance.unproven);
	if (acceptance.state !== "accepted") return null;
	const { commit } = acceptance;
	const { lines, bad } = linesOf(root, slug);
	const text = readFileSync(join(home, file), "utf-8");
	const missing = notOnRecord(text, commit, lines);
	if (missing.length === 0) return null;
	// What cannot be read may be the proof.
	if (bad[0] !== undefined) throw new Error(bad[0]);
	return `with ${counted(missing.length)} not on record: ${missing.join(", ")}`;
};

/** What each accepted slice of `feature` stands without (see the header), and in `untold`
    why that cannot be told of one: it stops no step and no report. */
export const acceptedGaps = (
	place: Place,
	feature: FeatureView | null | undefined,
): { readonly gaps: readonly Gap[]; readonly untold: readonly string[] } => {
	const gaps: Gap[] = [];
	const untold: string[] = [];
	for (const slice of feature?.slices ?? []) {
		try {
			const text = gapOf(place, feature as FeatureView, slice);
			if (text !== null) gaps.push({ id: slice.id, text });
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			untold.push(
				`cannot tell which proofs the accepted slice ${slice.id} stands without: ${why}`,
			);
		}
	}
	return { gaps, untold };
};

/** A gap as `odin next` and the Evidence Card show it. */
export const acceptedLine = ({ id, text }: Gap): string =>
	`accepted: ${id} ${text}`;
