// next-walk.ts: the walk of `odin next` through a feature (odin-next-v1). The feature
// first goes through status's own precedence over its files alone (next-parts.ts
// statusStop). Then its slices are walked from the slice views, in file order, before
// any git lookup that could refuse: an accepted slice is passed (its commit the next
// one's base); the first other one is current:
//   void acceptance  the proofs owed at the commit to accept again, then accept-again;
//   no build_branch, or head equal to base  build-owed;
//   gates (slice-gate.ts, by next-state.ts judgeBuilt);
//   a merge of the target solved by hand in the slice's files  its run on both sides of the
//   merge (hand-merge.ts), which an accepted slice owes too before the walk goes on;
//   gate-passed: normal  review-or-accept (a question: whether the candidate review ran is no record); fast  continue-or-accept
//   while the next slice file has no commit past it, else the walk goes on with this
//   commit as the next base.
// The first slice's base is integrationBase (call-context.ts), or the one its preflight
// ran on where git tells none (next-parts.ts firstBase); a later one's is the
// earlier slice's accepted (or, fast, gate-passed) commit, unless that one was accepted
// again at a fix that came later or holds this slice's work. Slices sharing one build
// branch: an earlier one's candidate is the commit of its newest preflight line in the
// branch's history. Past the last slice, HEAD must hold the commit of every one (else
// slices-apart, a person's step), then next-state.ts postBuild, the range being the
// last slice's (its base, exclusive, to the head), with the first slice the intent's
// `later_slices` names that has no file yet.
//
// Importable: featureOutcome.

import { isSettled } from "./acceptance-state.ts";
import { acceptedBefore } from "./fix-base.ts";
import { mergeOwing, tipOver } from "./hand-merge.ts";
import {
	buildOwed,
	type Call,
	firstBase,
	laterSlice,
	NORMAL,
	noCommitPast,
	type Placed,
	placed,
	statusStop,
	type Where,
} from "./next-parts.ts";
import type { Lane, NextReads } from "./next-read.ts";
import {
	type Ending,
	isBlockOpen,
	postBuild,
	type Step,
	short,
	step,
	unsure,
} from "./next-state.ts";
import { sliceCandidate } from "./slice-candidate.ts";
import { type Owing, SliceGate } from "./slice-gate.ts";
import {
	type FeatureView,
	isSliceFinished,
	type SliceView,
} from "./status-artifacts.ts";
import { namedSlice } from "./status-resolve.ts";
import { coveredWork, targetMerges, targetMergesIn } from "./target-merge.ts";

/** A slice's place in the walk: passed with its commit, or a step. */
type Walked =
	| Placed
	| { readonly commit: string; readonly base: string; readonly lane: Lane };

type Range = { readonly base: string; readonly candidate: string };

/** Where the walk stands between slices. */
type Left = {
	readonly prev: string | null;
	readonly base: string | null;
	readonly lane: Lane;
	/** The gate-passed slices the walk went on past, not accepted yet. */
	readonly passed: readonly Stand[];
};

const acceptedCommit = (slice: SliceView): string | null =>
	slice.acceptance?.state === "accepted" ? slice.acceptance.commit : null;

/** The step of a slice whose acceptance is void. */
const acceptAgain = (slice: SliceView): Step | null => {
	const { acceptance } = slice;
	if (acceptance?.state !== "void") return null;
	const { reason } = acceptance;
	return step({
		state: "accept-again",
		stage: "implement",
		next: `none (the developer accepts ${slice.id} again: ${reason})`,
		reason: `the acceptance of ${slice.id} is void`,
		gate: { name: "acceptance", state: "void", evidence: [reason] },
	});
};

const reviewOrAccept = (
	slice: SliceView,
	file: string,
	{ candidate }: Range,
): Step => {
	const c7 = short(candidate);
	return step({
		state: "review-or-accept",
		stage: "implement",
		next: `none (odin next cannot tell whether the candidate review of ${slice.id} at ${c7} ran: run /odin:implement ${file} to review it, or the developer accepts it, then odin accept)`,
		reason: `the gates of ${slice.id} pass at ${c7}; candidate reviews are not recorded`,
		gate: {
			name: "acceptance",
			state: "awaiting",
			evidence: [`acceptance: ${slice.acceptance?.state ?? "no record"}`],
		},
	});
};

/** A finished slice and the commit it stands at. */
type Stand = { readonly id: string; readonly commit: string };

/** The accepted slices whose commit some branch still holds: one that is settled (merged
    another way, its branch gone) is in no history to look in. */
const standsOf = (slices: readonly SliceView[]): Stand[] =>
	slices.flatMap((slice) => {
		const commit = acceptedCommit(slice);
		return commit === null || isSettled(slice.acceptance)
			? []
			: [{ id: slice.id, commit }];
	});

/** The step when `branch` holds the work of not every finished slice: a review, a
    validation or a pull request of it would leave out `missing`. */
const slicesApart = (branch: string, missing: readonly Stand[]): Step => {
	const named = missing
		.map(({ id, commit }) => `${id} at ${short(commit)}`)
		.join(", ");
	return step({
		state: "slices-apart",
		stage: "deep-review",
		next: `none (the developer brings the slices together: check out the branch that holds every one, or merge into ${branch} the one with ${named}; but when that work is in ${branch} already, by a squash or a rebase, do not merge it again: delete its old build branch once nothing else is on it, with git branch -D)`,
		reason: `${branch} does not hold ${named}`,
		gate: { name: "acceptance", state: "pending", evidence: [named] },
	});
};

class FeatureWalk {
	readonly r: NextReads;
	readonly feature: FeatureView;
	readonly slices: readonly SliceView[];
	readonly intent: ReturnType<NextReads["docAt"]>;
	readonly gate: SliceGate;

	constructor(r: NextReads, feature: FeatureView) {
		this.r = r;
		this.gate = new SliceGate(r, feature);
		this.feature = feature;
		this.slices = feature.slices;
		this.intent = feature.intent === null ? null : r.docAt(feature.intent.file);
	}

	where(slice: SliceView, lane: Lane, contract: string | null = null): Where {
		return placed(
			{
				scope: "feature",
				feature: this.feature.slug,
				slice: slice.id,
				contract,
				slice_file: this.r.open(slice.file),
			},
			lane,
		);
	}

	contractOf(slice: SliceView): string | null {
		const own = this.gate.own(slice);
		return own.length === 1 ? (own[0]?.id ?? null) : null;
	}

	contract(slice: SliceView): string {
		const id = this.contractOf(slice);
		if (id !== null) return id;
		const file = this.r.open(slice.file);
		throw unsure(
			`cannot tell the contract of ${file}: one ### Test Contract per slice file`,
			`give ${file} one Test Contract, then run odin next again`,
		);
	}

	lane(slice: SliceView, range: Range | null): Lane {
		return this.r.laneOf(this.intent, this.r.docAt(slice.file), range);
	}

	/** The head of slice `slice`'s build branch, a merge of the target on top of it left
	    out; an unaccepted slice whose branch is gone is an Unsure. */
	headOf(slice: SliceView): string {
		const branch = slice.build_branch ?? "";
		const head = this.r.commitOf(`refs/heads/${branch}`);
		if (head !== null) return targetMerges(this.r.root, head)?.work ?? head;
		throw unsure(
			`build_branch ${branch} of slice ${slice.id} is no local branch`,
			`the developer restores ${branch} or settles slice ${slice.id}`,
		);
	}

	/** The candidate of slice `i` built on `head`, by the one rule (slice-candidate.ts)
	    reprove-red checks a named slice's commit against. */
	candidate(i: number, head: string): string {
		const reads = {
			slices: this.slices,
			preflightsOf: (s: SliceView) => this.gate.ownRan(s),
			reaches: this.r.reaches,
		};
		const found = sliceCandidate(reads, { index: i, head });
		if ("sha" in found) return found.sha;
		const slice = this.slices[i] as SliceView;
		throw unsure(
			found.why,
			`run odin preflight for slice ${slice.id} at its own commit, then odin next again`,
		);
	}

	/** The base of slice `i`: integrationBase for the first, else `prev`. */
	baseOf(i: number, prev: string | null, candidate: string): string {
		const slice = this.slices[i] as SliceView;
		if (i === 0)
			return firstBase(
				this.r,
				candidate,
				this.gate.firstWork(slice, candidate),
			);
		// The earlier slice may be accepted at a commit that holds this one too: the
		// combined one, or a fix.
		if (prev !== null && this.gate.isBuilt(slice, prev))
			return this.workBase(slice, candidate);
		if (prev !== null)
			return this.gate.startAfter({
				base: prev,
				candidate,
				accepted: acceptedBefore(this.slices, i),
			});
		throw unsure(
			`the slice before ${slice.id} has no accepted commit`,
			"the developer accepts it first (odin accept), then runs odin next again",
		);
	}

	/** The base of `slice`, built up to `commit`, when the commit the slice before it is
	    accepted at does not tell it. With nothing that does, the whole feature's: too wide
	    a range hides no review. */
	workBase(slice: SliceView, commit: string): string {
		const before = this.gate.before(this.slices.indexOf(slice), commit);
		return before || this.featureBase(commit);
	}

	/** The base of the whole feature, its first slice's, with work up to `commit`. */
	featureBase(commit: string): string {
		const first = this.slices[0] as SliceView;
		const work = this.gate.firstWork(first, commit);
		return firstBase(this.r, commit, { ...work, isBuilt: () => true });
	}

	/** The range of slice `i`, unfinished and with a build branch, built on `prev`. */
	built(i: number, prev: string | null): Range | Placed {
		const slice = this.slices[i] as SliceView;
		const head = this.headOf(slice);
		const contract = this.contract(slice);
		const candidate = this.candidate(i, head);
		const base = this.baseOf(i, prev, candidate);
		if (this.r.isUnbuilt({ base, candidate })) {
			const { preflight } = this.gate.firstWork(slice, candidate);
			return {
				where: this.where(slice, this.lane(slice, null), contract),
				step: buildOwed(
					this.r.open(slice.file),
					noCommitPast(`slice ${slice.id}`, base, preflight()),
				),
			};
		}
		return { base, candidate };
	}

	/** The step of slice `i` whose acceptance is void, or null when it is not: the proofs
	    it owes first, as `odin accept` would ask for them, then the developer. */
	again(i: number): Placed | null {
		const slice = this.slices[i] as SliceView;
		const step = acceptAgain(slice);
		if (step === null) return null;
		const commit = this.gate.againAt(slice);
		const owed = commit === null ? null : this.gate.owing(i, commit);
		const where = this.where(
			slice,
			this.lane(slice, null),
			owed?.built.contract,
		);
		return { where, step: owed?.step ?? step };
	}

	/** Slice `i`, unfinished, with the commit `prev` the one before it left. */
	current(i: number, prev: string | null): Walked {
		const slice = this.slices[i] as SliceView;
		const again = this.again(i);
		if (again !== null) return again;
		if (slice.build_branch === undefined)
			return {
				where: this.where(slice, this.lane(slice, null)),
				step: buildOwed(
					this.r.open(slice.file),
					`slice ${slice.id} records no build_branch`,
				),
			};
		const built = this.built(i, prev);
		if ("step" in built) return built;
		const { candidate, base } = built;
		const lane = this.lane(slice, built);
		const owed =
			this.gate.owing(i, candidate) ??
			this.mergeOwing(slice, { from: base, commit: candidate });
		const contract = owed?.built.contract ?? this.contract(slice);
		const step = owed?.step ?? this.passed(i, built, lane);
		if (step !== null)
			return { where: this.where(slice, lane, contract), step };
		return { commit: candidate, base, lane };
	}

	/** What slice `i`, proven or accepted at `commit`, owes after the merges of the target
	    past `from` (hand-merge.ts). */
	mergeOwing(
		slice: SliceView,
		{ from, commit }: { readonly from: string; readonly commit: string },
	): Owing | null {
		const index = this.slices.indexOf(slice);
		const tip = tipOver(this.r, commit, slice.build_branch);
		return mergeOwing(this.gate, { index, from, tip });
	}

	/** The step the accepted `slice` still owes, or null: its acceptance stays, but the
	    feature does not go on past a merge that may have lost its work. */
	afterAccepted(slice: SliceView): Placed | null {
		const commit = acceptedCommit(slice) ?? "";
		const owed = this.mergeOwing(slice, { from: commit, commit });
		if (owed === null) return null;
		const lane = this.lane(slice, null);
		return {
			where: this.where(slice, lane, owed.built.contract),
			step: owed.step,
		};
	}

	/** The step of gate-passed slice `i`, or null when the walk goes on past it. */
	passed(i: number, built: Range, lane: Lane): Step | null {
		const slice = this.slices[i] as SliceView;
		if (!lane.fast)
			return reviewOrAccept(slice, this.r.open(slice.file), built);
		const next = this.slices[i + 1];
		if (next === undefined || this.started(next, built)) return null;
		return step({
			state: "continue-or-accept",
			stage: "implement",
			next: `none (accept ${slice.id} with odin accept, or continue to ${next.id} with /odin:implement ${this.r.open(next.file)})`,
			reason: `the gates of ${slice.id} pass at ${short(built.candidate)}; a fast lane is never assumed between slices`,
			gate: { name: "acceptance", state: "awaiting", evidence: [] },
		});
	}

	/** True when slice `next` has a commit past the built candidate on its build
	    branch. */
	started(next: SliceView, built: Range): boolean {
		if (next.build_branch === undefined) return false;
		if (this.r.commitOf(`refs/heads/${next.build_branch}`) === null)
			return false;
		const head = this.headOf(next);
		const commit = built.candidate;
		return (
			this.r.reaches(commit, head) &&
			!this.r.isUnbuilt({ base: commit, candidate: head })
		);
	}

	/** The base of the accepted `slice`. The slice before it, accepted again
	    after a fix, may stand at a later commit, or at one that holds this slice's work. */
	acceptedBase(slice: SliceView, { prev, base }: Left): string | null {
		const accepted = acceptedCommit(slice) ?? "";
		if (slice === this.slices[0]) return this.featureBase(accepted);
		if (prev === null) return null;
		if (prev === accepted) return base;
		const isBefore =
			this.r.reaches(prev, accepted) && !this.gate.isBuilt(slice, prev);
		return isBefore
			? this.startOf(slice, { base: prev, candidate: accepted })
			: this.workBase(slice, accepted);
	}

	/** Where the accepted `slice` starts after `base`, as before it was accepted: past the
	    fixes of earlier work and the merges of the target. A block whose fix nobody
	    reviewed keeps the older base, or no later step would see it. */
	startOf(slice: SliceView, { base, candidate }: Range): string {
		const accepted = acceptedBefore(this.slices, this.slices.indexOf(slice));
		const start = this.gate.startAfter({ base, candidate, accepted });
		if (start === base) return base;
		const range = { base, until: start, head: this.r.head ?? candidate };
		return isBlockOpen(this.r.chainLook, range) ? base : start;
	}

	/** Where the walk stands past accepted slice `i`. */
	pastAccepted(i: number, left: Left): Left {
		const slice = this.slices[i] as SliceView;
		const accepted = acceptedCommit(slice) ?? "";
		const base = this.acceptedBase(slice, left);
		const lane = this.lane(
			slice,
			base === null ? null : { base, candidate: accepted },
		);
		return { ...left, prev: accepted, base, lane };
	}

	/** The walk: the first slice that owes a step, else what follows the slices. */
	run(only: SliceView | null): Placed {
		let left: Left = { prev: null, base: null, lane: NORMAL, passed: [] };
		for (const i of this.slices.keys()) {
			const walked = this.past(i, only, left);
			if ("step" in walked) return walked;
			left = walked;
		}
		return this.ending(left);
	}

	/** Where the walk stands past slice `i`, or the step it owes. */
	past(i: number, only: SliceView | null, left: Left): Left | Placed {
		const slice = this.slices[i] as SliceView;
		const accepted = acceptedCommit(slice);
		if (only !== null && slice !== only) return { ...left, prev: accepted };
		if (accepted !== null)
			return this.afterAccepted(slice) ?? this.pastAccepted(i, left);
		// Done before acceptance records existed: `status: done` and no record.
		if (isSliceFinished(slice)) return { ...left, prev: null };
		const walked = this.current(i, left.prev);
		if ("step" in walked) return walked;
		const { commit, base, lane } = walked;
		const passed = [...left.passed, { id: slice.id, commit }];
		return { prev: commit, base, lane, passed };
	}

	/** The last slice's range: its base and the head. */
	rangeOf({ base }: Left): Range {
		const head = this.r.head;
		if (head !== null && base !== null) return { base, candidate: head };
		throw unsure(
			"cannot tell the range of the last slice: it has no base",
			"the developer accepts the slices with odin accept, then runs odin next again",
		);
	}

	ending(left: Left): Placed {
		const { lane } = left;
		const range = this.rangeOf(left);
		const where = placed(
			{ scope: "feature", feature: this.feature.slug },
			lane,
		);
		const missing = [...standsOf(this.slices), ...left.passed].filter(
			({ commit }) => !this.r.reaches(commit, range.candidate),
		);
		if (missing.length > 0)
			return { where, step: slicesApart(this.r.branch, missing) };
		const intent =
			this.feature.intent?.file ?? `${this.feature.path}/intent.md`;
		const end: Ending = {
			kind: "feature",
			doc: this.r.open(intent),
			folder: this.r.open(this.feature.path),
			base: range.base,
			head: range.candidate,
			merged: targetMerges(this.r.root, range.candidate),
			covered: coveredWork(this.r.root, range.candidate),
			merges: targetMergesIn(this.r.root, {
				base: range.base,
				tip: range.candidate,
			}),
			fast: lane.fast,
			toAccept: this.slices
				.filter((s) => acceptedCommit(s) === null)
				.map((s) => s.id),
			later: laterSlice(this.r, this.feature),
		};
		return { step: postBuild(this.r.chainLook, end), where };
	}
}

/** The slice `--slice` names, or null without one. */
const onlySlice = (feature: FeatureView, call: Call): SliceView | null => {
	if (call.slice === undefined) return null;
	const found = namedSlice(feature, call.slice);
	if ("why" in found)
		throw unsure(found.why, "pass --slice <id> of one slice file");
	return found.ok;
};

/** The step of `feature`: status's approval stop, else the walk of its slices. */
export const featureOutcome = (
	r: NextReads,
	feature: FeatureView,
	call: Call,
): Placed => {
	const stop = statusStop(r, feature, []);
	if (stop !== null)
		return {
			step: stop,
			where: placed({ scope: "feature", feature: feature.slug }),
		};
	return new FeatureWalk(r, feature).run(onlySlice(feature, call));
};
