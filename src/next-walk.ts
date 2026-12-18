// next-walk.ts: the walk of `odin next` through a feature (odin-next-v1). The feature
// first goes through status's own precedence over its files alone (next-parts.ts
// statusStop). Then its slices are walked from the slice views, in file order, before
// any git lookup that could refuse: an accepted slice is passed (its commit the next
// one's base); the first other one is current:
//   void acceptance  accept-again;   no build_branch, or head equal to base  build-owed;
//   gates (next-state.ts judgeBuilt);   gate-passed: normal  review-or-accept (a
//   question: whether the candidate review ran is no record); fast  continue-or-accept
//   while the next slice file has no commit past it, else the walk goes on with this
//   commit as the next base.
// The first slice's base is integrationBase (call-context.ts); a later one's is the
// earlier slice's accepted (or, fast, gate-passed) commit. Slices sharing one build
// branch: an earlier one's candidate is the commit of its newest preflight line in the
// branch's history. Past the last slice, next-state.ts postBuild, the range being the
// last slice's (its base, exclusive, to the head).
//
// Importable: featureOutcome.

import {
	buildOwed,
	type Call,
	firstBase,
	NORMAL,
	type Placed,
	placed,
	preflightCall,
	statusStop,
	type Where,
} from "./next-parts.ts";
import type { Lane, NextReads } from "./next-read.ts";
import {
	type Built,
	type Ending,
	judgeBuilt,
	postBuild,
	type Step,
	short,
	step,
	unsure,
} from "./next-state.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";
import { namedSlice } from "./status-resolve.ts";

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
};

const acceptedCommit = (slice: SliceView): string | null =>
	slice.acceptance?.state === "accepted" ? slice.acceptance.commit : null;

/** Done before acceptance records existed: no record, `status: done`. */
const isLegacyDone = (slice: SliceView): boolean =>
	slice.acceptance === undefined && slice.status === "done";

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

const reviewOrAccept = (slice: SliceView, built: Built): Step => {
	const c7 = short(built.candidate);
	return step({
		state: "review-or-accept",
		stage: "implement",
		next: `none (odin next cannot tell whether the candidate review of ${slice.id} at ${c7} ran: run /odin:implement ${built.file} to review it, or the developer accepts it, then odin accept)`,
		reason: `the gates of ${slice.id} pass at ${c7}; candidate reviews are not recorded`,
		gate: {
			name: "acceptance",
			state: "awaiting",
			evidence: [`acceptance: ${slice.acceptance?.state ?? "no record"}`],
		},
	});
};

class FeatureWalk {
	readonly r: NextReads;
	readonly feature: FeatureView;
	readonly slices: readonly SliceView[];
	readonly intent: ReturnType<NextReads["docAt"]>;

	constructor(r: NextReads, feature: FeatureView) {
		this.r = r;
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
		return this.r.contractOf(this.r.abs(slice.file));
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

	/** The head of slice `slice`'s build branch; an unaccepted slice whose branch is
	    gone is an Unsure. */
	headOf(slice: SliceView): string {
		const branch = slice.build_branch ?? "";
		const head = this.r.commitOf(`refs/heads/${branch}`);
		if (head !== null) return head;
		throw unsure(
			`build_branch ${branch} of slice ${slice.id} is no local branch`,
			`the developer restores ${branch} or settles slice ${slice.id}`,
		);
	}

	/** True when a later unfinished slice than `i` sharing its branch has a preflight
	    line while slice `i` has none. */
	laterHasPreflight(sharing: readonly SliceView[]): boolean {
		return sharing.some((s) => {
			const id = this.contractOf(s);
			return (
				id !== null && this.r.preflightsOf(this.feature.slug, id).length > 0
			);
		});
	}

	/** The candidate of slice `i` built on `head`: the head, or, while later unfinished
	    slices share its branch, its newest preflight line in the branch's history. */
	candidate(i: number, head: string, contract: string): string {
		const slice = this.slices[i] as SliceView;
		const sharing = this.slices
			.slice(i + 1)
			.filter(
				(s) =>
					s.build_branch === slice.build_branch && acceptedCommit(s) === null,
			);
		if (sharing.length === 0) return head;
		const own = this.r
			.preflightsOf(this.feature.slug, contract)
			.find((p) => this.r.reaches(p.commit, head));
		if (own !== undefined) return own.commit;
		if (!this.laterHasPreflight(sharing)) return head;
		throw unsure(
			`cannot tell which commit of ${slice.build_branch} is slice ${slice.id}'s: a later slice has a preflight line and ${slice.id} has none`,
			`run odin preflight for slice ${slice.id} at its own commit, then odin next again`,
		);
	}

	/** The base of slice `i`: integrationBase for the first, else `prev`. */
	baseOf(i: number, prev: string | null, candidate: string): string {
		if (i === 0) return firstBase(this.r, candidate);
		if (prev !== null) return prev;
		const slice = this.slices[i] as SliceView;
		throw unsure(
			`the slice before ${slice.id} has no accepted commit`,
			"the developer accepts it first (odin accept), then runs odin next again",
		);
	}

	/** True when `odin preflight` with no argument works out this very call. */
	isBare(
		i: number,
		slice: SliceView,
		head: string,
		candidate: string,
	): boolean {
		const earlier = this.slices[i - 1];
		const sharing = this.slices.filter(
			(s) =>
				s !== slice &&
				s.build_branch === slice.build_branch &&
				acceptedCommit(s) === null,
		);
		const onBranch =
			slice.build_branch === this.r.branch &&
			candidate === head &&
			sharing.length === 0;
		return (
			onBranch && (earlier === undefined || acceptedCommit(earlier) !== null)
		);
	}

	/** Slice `i`, unfinished and with a build branch, built on `prev`. */
	built(i: number, prev: string | null): Built | Placed {
		const slice = this.slices[i] as SliceView;
		const file = this.r.open(slice.file);
		const head = this.headOf(slice);
		const contract = this.contract(slice);
		const candidate = this.candidate(i, head, contract);
		const base = this.baseOf(i, prev, candidate);
		if (base === candidate)
			return {
				where: this.where(slice, this.lane(slice, null), contract),
				step: buildOwed(
					file,
					`slice ${slice.id} has no commit past its base ${short(base)}`,
				),
			};
		const range = { base, candidate };
		return {
			file,
			abs: this.r.abs(slice.file),
			feature: this.feature.slug,
			contract,
			base,
			candidate,
			preflight: this.isBare(i, slice, head, candidate)
				? "odin preflight"
				: preflightCall(file, range),
		};
	}

	/** Slice `i`, unfinished, with the commit `prev` the one before it left. */
	current(i: number, prev: string | null): Walked {
		const slice = this.slices[i] as SliceView;
		const unbuilt =
			acceptAgain(slice) ??
			(slice.build_branch === undefined
				? buildOwed(
						this.r.open(slice.file),
						`slice ${slice.id} records no build_branch`,
					)
				: null);
		if (unbuilt !== null)
			return {
				where: this.where(slice, this.lane(slice, null)),
				step: unbuilt,
			};
		const built = this.built(i, prev);
		if ("step" in built) return built;
		const lane = this.lane(slice, built);
		const where = this.where(slice, lane, built.contract);
		const owed =
			judgeBuilt(this.r.sliceLook, built) ?? this.passed(i, built, lane);
		if (owed !== null) return { where, step: owed };
		return { commit: built.candidate, base: built.base, lane };
	}

	/** The step of gate-passed slice `i`, or null when the walk goes on past it. */
	passed(i: number, built: Built, lane: Lane): Step | null {
		const slice = this.slices[i] as SliceView;
		if (!lane.fast) return reviewOrAccept(slice, built);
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
	started(next: SliceView, built: Built): boolean {
		if (next.build_branch === undefined) return false;
		const head = this.r.commitOf(`refs/heads/${next.build_branch}`);
		const commit = built.candidate;
		return head !== null && head !== commit && this.r.reaches(commit, head);
	}

	/** Where the walk stands past accepted slice `i`. */
	pastAccepted(i: number, left: Left): Left {
		const slice = this.slices[i] as SliceView;
		const accepted = acceptedCommit(slice) ?? "";
		const sameAsPrev = left.prev === accepted;
		const base =
			i === 0
				? firstBase(this.r, accepted)
				: sameAsPrev
					? left.base
					: left.prev;
		const lane = this.lane(
			slice,
			base === null ? null : { base, candidate: accepted },
		);
		return { prev: accepted, base, lane };
	}

	/** The walk: the first slice that owes a step, else what follows the slices. */
	run(only: SliceView | null): Placed {
		let left: Left = { prev: null, base: null, lane: NORMAL };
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
		if (accepted !== null) return this.pastAccepted(i, left);
		if (isLegacyDone(slice)) return { ...left, prev: null };
		const walked = this.current(i, left.prev);
		if ("step" in walked) return walked;
		return { prev: walked.commit, base: walked.base, lane: walked.lane };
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
		const intent =
			this.feature.intent?.file ?? `${this.feature.path}/intent.md`;
		const end: Ending = {
			kind: "feature",
			doc: this.r.open(intent),
			folder: this.r.open(this.feature.path),
			base: range.base,
			head: range.candidate,
			fast: lane.fast,
			toAccept: this.slices
				.filter((s) => acceptedCommit(s) === null)
				.map((s) => s.id),
		};
		const where = placed(
			{ scope: "feature", feature: this.feature.slug },
			lane,
		);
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
