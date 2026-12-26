// accepted-gaps.ts: the proofs that an accepted slice stands without, for `odin status`,
// `odin next` once the slices are done and the Evidence Card: how many and which.
//   - The acceptance record says it itself (`unproven`: the proofs and the reason) when the
//     developer accepted them as missing.
//   - A record without that says nothing, as those from before `odin accept` asked for the
//     proofs. Then the gate of `odin accept` (next-state.ts missingOf) judges the slice's
//     own contracts at the accepted commit again, so the two never disagree. Its fix rounds
//     are not asked for: the reviews tell of those.
// A contract with no line at all in the proof record is from before there was one, and tells
// nothing. It is told and never asked again: the developer accepted the slice. So the
// record is read apart from the caller's own reads, whose notes and questions stay as they
// are. The reason and what a run said are written text, which the card, being public, leaves
// out: it has the names of the proofs alone.
//
// Importable: unprovenText, acceptedGaps, acceptedLine, cardLine.

import { readFileSync } from "node:fs";
import type { Unproven } from "../skills/_shared/acceptance.mjs";
import {
	type ContractBehavior,
	type ContractTest,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { isSettled } from "./acceptance-state.ts";
import { readNext } from "./next-read.ts";
import { type Built, type Missing, missingOf } from "./next-state.ts";
import { isWrittenAs } from "./proof-log.ts";
import type { Run } from "./proof-read.ts";
import { SliceGate } from "./slice-gate.ts";
import { PASSED } from "./slice-passed.ts";
import type { FeatureView } from "./status-artifacts.ts";
import type { StatusRead } from "./status-read.ts";

/** A slice, the proofs it was accepted without, and the whole of it in words. */
type Gap = {
	readonly id: string;
	readonly proofs: readonly string[];
	readonly text: string;
};

const counted = (n: number): string => `${n} proof${n === 1 ? "" : "s"}`;

/** What the acceptance record itself says is missing. */
export const unprovenText = ({ proofs, reason }: Unproven): string =>
	`without proof of ${proofs.join(", ")}: ${reason} (${counted(proofs.length)})`;

/** `parse-v1 B1: no red at abc1234`, and that a test renamed since reads the same. */
const saidOf = ({ what }: Missing): string =>
	/: no (?:red|pin) at [0-9a-f]+$/.test(what)
		? `${what} (no run on record names it under this name)`
		: what;

/** The proofs of the own contracts of slice `i`, accepted at `commit`, that the gate
    misses. */
const missingAt = (gate: SliceGate, i: number, commit: string): Missing[] => {
	const { r, feature } = gate;
	return gate
		.judged(i, commit)
		.filter(({ isFix }) => isFix !== true)
		.filter((built) => {
			const { abs, contract } = built;
			const name = { feature: feature.slug, contract, abs };
			return (
				r.preflightsOf(name).length > 0 || r.sliceLook.rows(built).length > 0
			);
		})
		.filter((built) => !isPlainlyProven(gate, built))
		.flatMap((built) => missingOf(r.sliceLook, built));
};

/** Whether the record itself shows every proof of `built`: a preflight that passed and left
    nothing open, no run that failed, and a proven run of each test that a Test line names,
    or of each behaviour that has none. Then the gate, which plans the slice's proofs anew
    and takes seconds, is not asked; in any doubt it is, so no proven slice is ever called
    unproven. A second test of the same name that never ran is not seen this way. */
const isPlainlyProven = ({ r }: SliceGate, built: Built): boolean => {
	const line = r.sliceLook.preflight(built);
	const isWhole = PASSED.has(line?.verdict ?? "") && line?.unread?.length === 0;
	const runs = r.sliceLook.runs(built);
	if (!isWhole || runs.some(({ state }) => state !== "proven")) return false;
	return parseTestContract(readFileSync(built.abs, "utf-8"), built.contract)
		.behaviors.filter(({ pin, refactorPin }) => !pin || refactorPin)
		.every((one) => hasRuns(runs, one));
};

/** Whether `runs` hold one of each test of the behaviour. */
const hasRuns = (
	runs: readonly Run[],
	{ id, tests, refactorPin }: ContractBehavior,
): boolean => {
	const kind = refactorPin ? "pin" : "red";
	const own = runs.filter((run) => run.kind === kind);
	if (tests.length === 0) return own.some((run) => run.behaviour === id);
	// The gate asks for the file as the contract writes it.
	const isRunOf = (test: ContractTest, run: Run): boolean =>
		run.test.startsWith(`${test.path}::`) && isWrittenAs(run.test, test);
	return tests.every((test) => own.some((run) => isRunOf(test, run)));
};

const gapOf = (gate: () => SliceGate, feature: FeatureView, i: number) => {
	const { acceptance } = feature.slices[i] ?? {};
	if (acceptance === undefined) return null;
	if ("unproven" in acceptance && acceptance.unproven !== undefined) {
		const { unproven } = acceptance;
		return { proofs: unproven.proofs, text: unprovenText(unproven) };
	}
	// Of a settled one the history that the gate reads may be gone.
	if (acceptance.state !== "accepted" || isSettled(acceptance)) return null;
	const missing = missingAt(gate(), i, acceptance.commit);
	if (missing.length === 0) return null;
	return {
		proofs: missing.map(({ name }) => name),
		text: `with ${counted(missing.length)} not on record: ${missing.map(saidOf).join("; ")}`,
	};
};

/** What each accepted slice of `feature`, as `read` shows it, stands without (see the
    header), and in `untold` why that cannot be told of one: it stops no step and no
    report. */
export const acceptedGaps = (
	read: StatusRead,
	feature: FeatureView | null | undefined,
): { readonly gaps: readonly Gap[]; readonly untold: readonly string[] } => {
	const gaps: Gap[] = [];
	const untold: string[] = [];
	if (!feature) return { gaps, untold };
	const { root } = read.repo;
	let known: SliceGate | undefined;
	// Read once, and only when a slice needs it.
	const gate = (): SliceGate => {
		known ??= new SliceGate(readNext(root, root, read), feature);
		return known;
	};
	for (const [i, { id }] of feature.slices.entries()) {
		try {
			const gap = gapOf(gate, feature, i);
			if (gap !== null) gaps.push({ id, ...gap });
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			untold.push(
				`cannot tell which proofs the accepted slice ${id} stands without: ${why}`,
			);
		}
	}
	return { gaps, untold };
};

/** A gap as `odin next` shows it. */
export const acceptedLine = ({ id, text }: Gap): string =>
	`accepted: ${id} ${text}`;

/** A gap as the public card shows it. A name is code there, so that nothing in it is
    markup or a mention. */
export const cardLine = ({ id, proofs }: Gap): string =>
	`accepted: ${id} without ${counted(proofs.length)}: ${proofs.map((name) => `\`${name.replaceAll("`", "'")}\``).join(", ")}`;
