// board-gates.ts — what the proof record says of each built slice nobody accepted yet, for
// `odin board`'s page. status calls such a slice `awaiting` as soon as a preflight log is
// kept, which proves nothing; here it is judged as `odin next` and `odin accept` do
// (slice-gate.ts for the contracts and commits, next-state.ts judgeBuilt):
//   ready    the record shows every proof: the developer has it reviewed or accepts it
//            (`odin accept` runs the full check then);
//   failed   a proof or the preflight broke, or a proof did not hold: a person decides;
//   fixing   the preflight found something, which is an agent's work;
//   owed     a preflight or a proof is still missing;
//   unknown  it cannot be told, with why: never read as ready or as missing.
//
// Only the record is asked, by the behaviours of the contract: preflight's own plan of every
// proof can take half a minute. A record that may hold a proof under no behaviour (a run
// of a whole file, a test with another title) while one is missing is unknown, never owed;
// so is one that looks whole while a behaviour has several tests, each owing its own proof.

import { readFileSync } from "node:fs";
import { parseTestContract } from "../skills/_shared/test-contract.mjs";
import { mergeOwed, tipOver } from "./hand-merge.ts";
import { type NextReads, readNext } from "./next-read.ts";
import { type Built, judgeBuilt, type Step, short } from "./next-state.ts";
import { sliceCandidate } from "./slice-candidate.ts";
import { SliceGate } from "./slice-gate.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";
import type { StatusRead } from "./status-read.ts";
import { targetMerges } from "./target-merge.ts";

export type GateState = "ready" | "failed" | "fixing" | "owed" | "unknown";

/** What the proofs of the slice `file` say, and why. */
export type Gate = {
	readonly file: string;
	readonly state: GateState;
	readonly reason: string;
};

/** A feature and the worktree it was read in. */
export type FoundFeature = {
	readonly feature: FeatureView;
	readonly read: StatusRead;
};

export const isAwaiting = ({ acceptance }: SliceView): boolean =>
	acceptance?.state === "awaiting";

/** What `gates` hold of the awaiting slice `file`; one nobody judged is unknown. */
export const gateOf = (gates: readonly Gate[], file: string): Gate =>
	gates.find((g) => g.file === file) ?? {
		file,
		state: "unknown",
		reason: "its proofs were not read",
	};

const behavioursOf = ({ abs, contract }: Built) =>
	parseTestContract(readFileSync(abs, "utf-8"), contract).behaviors;

/** True when a proof of `built` may be on record under no behaviour of its contract. */
const mayHoldOther = (r: NextReads, built: Built): boolean =>
	r.sliceLook.runs(built).some((run) => run.behaviour === "unmapped") ||
	behavioursOf(built).some((b) => b.tests.some((t) => t.title === undefined));

/** A behaviour that owes a proof of more than one test: one proven run of it is not all. */
const severalTests = (built: Built): string | undefined =>
	behavioursOf(built).find((b) => !b.pin && b.tests.length > 1)?.id;

/** The record alone, without preflight's plan. */
const NO_PLAN = { calls: () => [], unnamed: () => [] };

/** The step `built` owes by its record, or null when it shows every proof; throws when
    the record cannot tell (see the header). */
const stepOf = (r: NextReads, built: Built): Step | null => {
	const step = judgeBuilt({ ...r.sliceLook, ...NO_PLAN }, built);
	if (step?.state === "red-owed" && mayHoldOther(r, built))
		throw new Error(
			`a proof of ${built.contract} names no behaviour, so the record cannot tell what is missing`,
		);
	const several = step === null ? severalTests(built) : undefined;
	if (several !== undefined)
		throw new Error(
			`${built.contract} ${several} has several tests, and the record alone cannot tell that each was proven`,
		);
	return step;
};

const stateOf = (step: Step): GateState => {
	if (step.who === "human") return "failed";
	return step.gate?.state === "failed" ? "fixing" : "owed";
};

/** The head of the slice's build branch, as next-walk.ts headOf: a merge of the target
    on top is no slice's work. */
const headOf = (r: NextReads, { build_branch: branch }: SliceView): string => {
	const tip = r.commitOf(`refs/heads/${branch ?? ""}`);
	if (tip === null) throw new Error("its build branch is no local branch");
	return targetMerges(r.root, tip)?.work ?? tip;
};

/** A slice of `slices`, a feature's, and the gate that judges them. */
type InFeature = {
	readonly gate: SliceGate;
	readonly slices: readonly SliceView[];
	readonly index: number;
};

/** The commit the slice at `index` is judged at: the candidate `odin next` takes
    (next-walk.ts candidate). A contract id two slices share is told apart by its file
    (slice-gate.ts ran). */
const candidateOf = ({ gate, slices, index }: InFeature): string => {
	const { r } = gate;
	const slice = slices[index] as SliceView;
	const head = headOf(r, slice);
	if (gate.own(slice).length === 0) throw new Error("it has no Test Contract");
	const found = sliceCandidate(
		{
			slices,
			preflightsOf: (s: SliceView) => gate.ownRan(s),
			reaches: r.reaches,
		},
		{ index, head },
	);
	if ("why" in found) throw new Error(found.why);
	return found.sha;
};

const judged = (at: InFeature): Omit<Gate, "file"> => {
	const { gate, index } = at;
	const commit = candidateOf(at);
	const own = gate.judged(index, commit);
	const { r, feature } = gate;
	const tip = tipOver(r, commit, feature.slices[index]?.build_branch);
	const place = { index, from: own[0]?.base ?? "", tip };
	const merged = mergeOwed(gate, place, { ...r.sliceLook, ...NO_PLAN });
	for (const built of [...own, ...merged]) {
		const step = stepOf(gate.r, built);
		if (step !== null) return { state: stateOf(step), reason: step.reason };
	}
	return {
		state: "ready",
		reason: `the record shows every proof at ${short(commit)}`,
	};
};

/** `judge`'s answer, or why there is none. */
const told = (judge: () => Omit<Gate, "file">): Omit<Gate, "file"> => {
	try {
		return judge();
	} catch (error) {
		const reason = error instanceof Error ? error.message : String(error);
		return { state: "unknown", reason };
	}
};

/** What the proofs of every awaiting slice of `found` say; each worktree is read once. */
export const gatesOf = (found: readonly FoundFeature[]): Gate[] => {
	const reads = new Map<StatusRead, NextReads>();
	const readsOf = (read: StatusRead): NextReads => {
		const known = reads.get(read) ?? readNext(read.repo.root, undefined, read);
		reads.set(read, known);
		return known;
	};
	return found.flatMap(({ feature, read }) =>
		feature.slices.flatMap((slice, index) =>
			isAwaiting(slice)
				? [
						{
							file: slice.file,
							...told(() =>
								judged({
									gate: new SliceGate(readsOf(read), feature),
									slices: feature.slices,
									index,
								}),
							),
						},
					]
				: [],
		),
	);
};
