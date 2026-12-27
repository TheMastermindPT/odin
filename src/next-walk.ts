// next-walk.ts: the walk of `odin next` through a feature (odin-next-v1). The feature
// first goes through status's own precedence over its files alone (next-parts.ts
// statusStop). Then its slices are walked from the slice views, in file order, before
// any git lookup that could refuse: an accepted slice is passed (its commit the next
// one's base); the first other one is current:
//   void acceptance  the proofs owed at the commit to accept again, then accept-again. One
//   that only a deep-review fix voids is passed as an accepted one: a later slice starts
//   at the fix, and all of them are asked again together, after the last slice;
//   no build_branch, or head equal to base  build-owed;
//   gates (slice-gate.ts, by next-state.ts judgeBuilt);
//   gate-passed: normal  accept-owed or review-or-accept, by the review record
//   (next-review.ts); fast  continue-or-accept while the next slice file has no commit past it, else the walk goes on with this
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
import { acceptedGaps, acceptedLine } from "./accepted-gaps.ts";
import { workBefore } from "./fix-base.ts";
import { suiteStop } from "./hand-merge.ts";
import { tellMutation } from "./mutation-owed.ts";
import {
	ASK_WITH,
	buildOwed,
	type Call,
	firstBase,
	laterSlice,
	NORMAL,
	noCommitPast,
	type Placed,
	placed,
	SUPPOSED,
	type Suppose,
	statusStop,
	TRIAL_NOTE,
	type Where,
} from "./next-parts.ts";
import type { Lane, NextReads } from "./next-read.ts";
import { reviewStep } from "./next-review.ts";
import {
	type Ending,
	isBlockOpen,
	keptText,
	postBuild,
	type Step,
	short,
	step,
	Unsure,
	unsure,
} from "./next-state.ts";
import { sliceCandidate } from "./slice-candidate.ts";
import { SliceGate } from "./slice-gate.ts";
import {
	type FeatureView,
	isApproved,
	isSliceFinished,
	type SliceView,
	stoodCommit,
} from "./status-artifacts.ts";
import { approvalOwed } from "./status-next.ts";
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

const ACCEPT_AGAIN = "accept-again";

/** What the developer is told of the proofs the voided `slices` were accepted without, ""
    with none. */
const gapsOf = (slices: readonly SliceView[]): string =>
	slices
		.flatMap(({ id, acceptance }) =>
			acceptance?.state === "void" && acceptance.unproven !== undefined
				? [`; ${id} was ${keptText(acceptance.unproven)}`]
				: [],
		)
		.join("");

/** The step of a slice whose acceptance is void. */
const acceptAgain = (slice: SliceView): Step | null => {
	const { acceptance } = slice;
	if (acceptance?.state !== "void") return null;
	const { reason } = acceptance;
	return step({
		state: "accept-again",
		stage: "implement",
		next: `none (the developer accepts ${slice.id} again: ${reason}${gapsOf([slice])}${ASK_WITH})`,
		reason: `the acceptance of ${slice.id} is void`,
		gate: { name: "acceptance", state: "void", evidence: [reason] },
	});
};

/** A finished slice and the commit it stands at. */
type Stand = { readonly id: string; readonly commit: string };

/** True for a slice that only a deep-review fix voids since the developer accepted it. */
const isFixVoid = (slice: SliceView): boolean =>
	slice.acceptance?.state === "void" && stoodCommit(slice) !== null;

/** The one step for the slices that only a deep-review fix voids; `commitOf` gives the
    commit each is accepted again at. */
const acceptTogether = (
	slices: readonly SliceView[],
	commitOf: (slice: SliceView) => string,
): Step => {
	const groups = [...Map.groupBy(slices, commitOf)];
	const named = groups
		.map(([at, all]) => `${all.map(({ id }) => id).join(", ")} at ${short(at)}`)
		.join(" and ");
	return step({
		state: "accept-again",
		stage: "implement",
		next: `none (the developer accepts ${named} again, then odin accept for each: deep-review fixes changed them after they were accepted${gapsOf(slices)}${ASK_WITH})`,
		reason: `the acceptance of ${slices.map(({ id }) => id).join(", ")} is void by a deep-review fix alone`,
		gate: {
			name: "acceptance",
			state: "void",
			evidence: slices.map((s) => `${s.id}: ${s.acceptance?.reason ?? ""}`),
		},
	});
};

/** The slices the developer accepted whose commit some branch still holds: one that is
    settled (merged another way, its branch gone) is in no history to look in. */
const standsOf = (slices: readonly SliceView[]): Stand[] =>
	slices.flatMap((slice) => {
		const commit = stoodCommit(slice);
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

/** Whether the caller's `id` names `slice` of `feature`. */
const sameSlice = (
	feature: FeatureView,
	id: string,
	slice: SliceView,
): boolean => {
	const found = namedSlice(feature, id);
	return "ok" in found && found.ok === slice;
};

class FeatureWalk {
	readonly r: NextReads;
	readonly feature: FeatureView;
	readonly slices: readonly SliceView[];
	readonly intent: ReturnType<NextReads["docAt"]>;
	readonly gate: SliceGate;
	readonly suppose: Suppose;

	constructor(r: NextReads, feature: FeatureView, suppose: Suppose) {
		this.r = r;
		this.suppose = suppose;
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
			return this.gate.startAfter(slice, {
				base: prev,
				candidate,
				...workBefore(this.slices, i),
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

	/** The base of `slice` for its `candidate`, the work under the merges of the target on
	    top of its branch: where those merges leave the start of a slice that holds no commit
	    yet, or the candidate when only a merge of the target's own lies on `base`, else
	    `base`. */
	unbuiltFrom(slice: SliceView, { base, candidate }: Range): string {
		const tip = this.r.commitOf(`refs/heads/${slice.build_branch ?? ""}`);
		if (tip === null || this.gate.isBuilt(slice, candidate)) return base;
		if (this.gate.hasNoWork({ base, candidate })) return candidate;
		const start = this.gate.startAfter(slice, {
			base,
			candidate: tip,
			accepted: [],
		});
		return this.r.isUnbuilt({ base: start, candidate }) ? start : base;
	}

	/** The range of slice `i`, unfinished and with a build branch, built on `prev`. */
	built(i: number, prev: string | null): Range | Placed {
		const slice = this.slices[i] as SliceView;
		const head = this.headOf(slice);
		const contract = this.contract(slice);
		const candidate = this.candidate(i, head);
		const base = this.unbuiltFrom(slice, {
			base: this.baseOf(i, prev, candidate),
			candidate,
		});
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
		const owed = this.gate.owing(i, candidate);
		const contract = owed?.built.contract ?? this.contract(slice);
		const step = owed?.step ?? this.passed(i, built, lane);
		if (step !== null)
			return { where: this.where(slice, lane, contract), step };
		const seen =
			prev === null ? base : this.seenFrom(base, { base: prev, candidate });
		return { commit: candidate, base: seen, lane };
	}

	/** The step of gate-passed `slice` in the normal lane, by its recorded reviews. */
	reviewed(slice: SliceView, range: Range): Step {
		const name = this.r.contractName({
			feature: this.feature.slug,
			contract: this.contract(slice),
			abs: this.r.abs(slice.file),
		});
		const asked = {
			id: slice.id,
			file: this.r.open(slice.file),
			acceptance: slice.acceptance?.state ?? "no record",
		};
		return reviewStep(this.r, asked, { name, ...range });
	}

	/** True when the caller asks to suppose the gate-passed `slice` accepted: its contract is
	    approved, or it names the slice as a trial, and nothing but the developer's yes is
	    missing. */
	isSupposed(slice: SliceView, { candidate }: Range): boolean {
		const { accepted, trials } = this.suppose;
		const isPassed = isApproved(slice.approval)
			? accepted
			: trials.some((id) => sameSlice(this.feature, id, slice));
		if (!isPassed) return false;
		this.r.notes.add(
			`${SUPPOSED}${slice.id} at ${candidate} is the base of what comes next: it is built and proven, and the developer has not accepted it`,
		);
		return true;
	}

	/** The step of gate-passed slice `i`, or null when the walk goes on past it. */
	passed(i: number, built: Range, lane: Lane): Step | null {
		const slice = this.slices[i] as SliceView;
		if (!lane.fast || !isApproved(slice.approval)) {
			const step = this.reviewed(slice, built);
			const isClear = step.state === "accept-owed";
			return isClear && this.isSupposed(slice, built) ? null : step;
		}
		if (this.isSupposed(slice, built)) return null;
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
		const accepted = stoodCommit(slice) ?? "";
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
	    fixes of earlier work and the merges of the target. */
	startOf(slice: SliceView, { base, candidate }: Range): string {
		const before = workBefore(this.slices, this.slices.indexOf(slice));
		const start = this.gate.startAfter(slice, { base, candidate, ...before });
		return this.seenFrom(start, { base, candidate });
	}

	/** `start`, or the older `base` while a review that found blockers in between waits for
	    a clear one: from `start` on no later step would see it. */
	seenFrom(start: string, { base, candidate }: Range): string {
		if (start === base) return base;
		const range = { base, until: start, head: this.r.head ?? candidate };
		return isBlockOpen(this.r.chainLook, range) ? base : start;
	}

	/** Where the walk stands past slice `i`, which the developer accepted. */
	pastAccepted(i: number, left: Left): Left {
		const slice = this.slices[i] as SliceView;
		const accepted = stoodCommit(slice) ?? "";
		const own = this.acceptedBase(slice, left);
		// The slice before it may be accepted at the fix itself: its open block counts here.
		const base =
			own === null || left.base === null || left.prev === null
				? own
				: this.seenFrom(own, { base: left.base, candidate: accepted });
		const lane = this.lane(
			slice,
			base === null ? null : { base, candidate: accepted },
		);
		return { ...left, prev: accepted, base, lane };
	}

	/** The walk: the full suite a merge solved by hand owes (hand-merge.ts), then the first
	    slice that owes a step, else what follows the slices. */
	run(only: SliceView | null): Placed {
		const suite = suiteStop(this.gate);
		if (suite !== null) {
			const feature = this.feature.slug;
			return { where: placed({ scope: "feature", feature }), step: suite };
		}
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
		const stood = stoodCommit(slice);
		if (only !== null && slice !== only) return { ...left, prev: stood };
		const isAsked = only !== null && isFixVoid(slice);
		if (stood !== null && !isAsked) return this.pastAccepted(i, left);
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

	/** What the slices that only a deep-review fix voids still owe, once no other slice does
	    and the intent plans no more: the proofs of the fix rounds first, then one question
	    for all of them. Null with none. */
	againTogether(): Placed | null {
		const voided = this.slices.filter(isFixVoid);
		const [first, ...more] = voided;
		if (first === undefined || laterSlice(this.r, this.feature) !== null)
			return null;
		const asked = voided.map((s) => this.again(this.slices.indexOf(s)));
		const owed = asked.find((a) => a !== null && a.step.state !== ACCEPT_AGAIN);
		if (more.length === 0 || owed) return owed ?? asked[0] ?? null;
		return {
			where: placed({ scope: "feature", feature: this.feature.slug }),
			step: acceptTogether(voided, (s) => this.gate.againAt(s) ?? ""),
		};
	}

	/** Says, beside any other step, that acceptances wait to be asked again. */
	tellVoided({ step }: Placed): void {
		const ids = this.slices.filter(isFixVoid).map(({ id }) => id);
		if (ids.length === 0 || step.state === ACCEPT_AGAIN) return;
		this.r.notes.add(
			`a deep-review fix voids the acceptance of ${ids.join(", ")}: they are asked again together, once, after the last slice`,
		);
	}

	/** Says what the accepted slices stand without (accepted-gaps.ts). */
	tellGaps(): void {
		const { gaps, untold } = acceptedGaps(this.r.read, this.feature);
		for (const line of [...gaps.map(acceptedLine), ...untold])
			this.r.notes.add(line);
	}

	ending(left: Left): Placed {
		const again = this.againTogether();
		if (again !== null) return again;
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
		this.tellGaps();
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
				.filter((s) => stoodCommit(s) === null)
				.map((s) => s.id),
			later: laterSlice(this.r, this.feature),
			isSupposed: this.suppose.accepted,
		};
		const step = postBuild(this.r.chainLook, end);
		const { doc, head } = end;
		tellMutation(this.r, { doc, base: this.wholeBase(range), head }, step);
		return { step, where };
	}

	/** The base of the whole feature, or that of its last slice when nothing tells it. */
	wholeBase({ base, candidate }: Range): string {
		try {
			return this.featureBase(candidate);
		} catch (error) {
			if (error instanceof Unsure) return base;
			throw error;
		}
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

const NOTHING: Suppose = { accepted: false, approved: [], trials: [] };

/** `feature` with the finished contracts that the caller asks to suppose approved read as
    approved, for its approval stop alone; each is noted. One that is not finished, or that
    was approved and changed since, waits as ever. */
const supposedApproved = (
	r: NextReads,
	feature: FeatureView,
	{ approved }: Suppose,
): FeatureView => {
	const wanted = new Set(
		approved.map((id) => {
			const found = namedSlice(feature, id);
			if ("ok" in found) return found.ok;
			throw unsure(found.why, "pass --suppose-approved <id> of a slice file");
		}),
	);
	const slices = feature.slices.map((slice): SliceView => {
		if (!wanted.has(slice) || approvalOwed(slice) !== "approve") return slice;
		r.notes.add(
			`${SUPPOSED}${TRIAL_NOTE}${slice.id} is not approved: what is built on it is a trial, until the developer approves it`,
		);
		return { ...slice, approval: "matches" };
	});
	return { ...feature, slices };
};

/** The step of `feature`: status's approval stop, else the walk of its slices. */
export const featureOutcome = (
	r: NextReads,
	feature: FeatureView,
	call: Call,
): Placed => {
	const { suppose = NOTHING } = call;
	const stop = statusStop(r, supposedApproved(r, feature, suppose), []);
	if (stop !== null)
		return {
			step: stop,
			where: placed({ scope: "feature", feature: feature.slug }),
		};
	const walk = new FeatureWalk(r, feature, suppose);
	const found = walk.run(onlySlice(feature, call));
	walk.tellVoided(found);
	return found;
};
