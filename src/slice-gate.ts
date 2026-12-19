// slice-gate.ts: which contracts a slice is judged by, at which commit and on which base,
// before it is accepted at a commit; the one answer `odin next` (next-walk.ts) and `odin
// accept` (accept-gate.ts) share, with the preflight call each of them names.
//
//   - The slice's own contract, at the commit. When its newest preflight ran at an earlier
//     commit in the same history, it is judged there instead, but only if every commit
//     after that one was judged too: a fix commit by the `fix<N>` contract that names its
//     review, any other by a passing preflight of a contract of the feature. That is the
//     fast lane's combined commit, and a slice accepted again after a fix. A commit nobody
//     judged (an amend, a rebase, one more edit, a merge) brings the slice back to the
//     commit, where it then owes its proofs.
//   - The `fix<N>` contract of each fix commit from there on, at that fix commit, on the
//     commit before it.
//
// The base of a slice's own contract is the caller's, else the one its preflight ran on,
// else the commit of the slice before it (accepted, or its newest preflight), else for the
// first slice integrationBase. With none of them the base stays "" and the preflight call
// says in words what to fill in: the agent knows its own commits.
//
// Importable: SliceGate, Owing.

import {
	commitsIn,
	type RangeCommit,
	reviewOf,
} from "../skills/_shared/commit-marks.mjs";
import { fixRoundsIn } from "./acceptance-fixes.ts";
import { integrationBase } from "./call-context.ts";
import { preflightCall } from "./next-parts.ts";
import type { NextReads } from "./next-read.ts";
import { type Built, judgeBuilt, type Step, unsure } from "./next-state.ts";
import type { Rev } from "./packet-types.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";

/** A Test Contract of the feature, the slice file holding it and its place there. */
type Contract = {
	readonly id: string;
	/** Home-relative, as status names it. */
	readonly file: string;
	/** A fix round's contract, with the review it names; null for a slice's own. */
	readonly fix: { readonly review: string | undefined } | null;
	/** True when the file holds no other contract. */
	readonly isOnly: boolean;
};

/** A step owed by a slice, and the contract that owes it. */
export type Owing = { readonly step: Step; readonly built: Built };

type Range = { readonly candidate: Rev; readonly base: Rev };

/** The place of a slice among the feature's. */
type Index = number;

const PASSED = new Set(["acceptable", "uncertain"]);

const isOpen = ({ acceptance }: SliceView): boolean =>
	acceptance?.state !== "accepted";

/** The base of a first slice at `commit`, or "" when nothing tells it. */
const firstBefore = (root: string, commit: Rev): Rev => {
	const found = integrationBase({ root, candidate: commit });
	return "why" in found || found.sha === commit ? "" : found.sha;
};

/** The preflight call naming a contract's file and range. */
const namedPreflight = (
	file: string,
	{ id, isOnly }: Contract,
	{ base, candidate }: Range,
): string => {
	const slice = isOnly ? undefined : id;
	if (base !== "") return preflightCall(file, { base, candidate, slice });
	const named = isOnly ? "" : ` --slice ${id}`;
	return `odin preflight --slice-file ${file}${named} --base <the commit before the work of ${id}> --candidate ${candidate}`;
};

/** The judged contracts of one feature's slices. */
export class SliceGate {
	readonly r: NextReads;
	readonly feature: FeatureView;
	readonly contracts: readonly Contract[];

	constructor(r: NextReads, feature: FeatureView) {
		this.r = r;
		this.feature = feature;
		this.contracts = feature.slices.flatMap(({ file }) => {
			const ids = r.contractsOf(r.abs(file));
			const rounds = ids.length === 0 ? [] : fixRoundsIn(r.textOf(file));
			return ids.map((id) => ({
				id,
				file,
				fix: rounds.find((round) => round.id === id) ?? null,
				isOnly: ids.length === 1,
			}));
		});
	}

	/** The slice's own contracts: those of its file that are no fix round. */
	own({ file }: SliceView): Contract[] {
		return this.contracts.filter((c) => c.file === file && c.fix === null);
	}

	/** Every preflight line of `contract`, newest first. */
	ran({ id }: Contract) {
		return this.r.preflightsOf(this.feature.slug, id);
	}

	/** The contract of the fix round `commit` is, or undefined. */
	fixOf(commit: RangeCommit): Contract | undefined {
		const review = reviewOf(commit);
		return review === null
			? undefined
			: this.contracts.find((c) => c.fix?.review === review);
	}

	/** True when `commit` was judged: a fix by its own contract (asked for apart), any
	    other by a passing preflight of some contract. */
	isJudged(commit: RangeCommit): boolean {
		if (reviewOf(commit) !== null) return this.fixOf(commit) !== undefined;
		return this.contracts.some((contract) => {
			const newest = this.ran(contract).find((p) => p.commit === commit.sha);
			return PASSED.has(newest?.verdict ?? "");
		});
	}

	/** The commits after `from` up to `commit`, or null when they do not end in it (a
	    merge) or one of them was not judged. */
	judgedSince(from: Rev, commit: Rev): readonly RangeCommit[] | null {
		const commits = commitsIn(this.r.root, from, commit);
		const isWhole =
			commits.at(-1)?.sha === commit && commits.every((c) => this.isJudged(c));
		return isWhole ? commits : null;
	}

	/** Where the slice's own contract is judged for `commit`, and the commits after it. */
	standing(
		contract: Contract,
		commit: Rev,
	): { readonly at: Rev; readonly since: readonly RangeCommit[] } {
		const from = this.ran(contract).find((p) =>
			this.r.reaches(p.commit, commit),
		)?.commit;
		if (from !== undefined && from !== commit) {
			const since = this.judgedSince(from, commit);
			if (since !== null) return { at: from, since };
		}
		const parent = this.r.commitOf(`${commit}^`);
		const itself =
			parent === null ? [] : commitsIn(this.r.root, parent, commit);
		return { at: commit, since: itself.filter((c) => c.sha === commit) };
	}

	/** The commit the work before slice `i` ended at, seen from `commit`, or "". */
	before(i: Index, commit: Rev): Rev {
		const earlier = this.feature.slices[i - 1];
		if (earlier === undefined) return firstBefore(this.r.root, commit);
		const ends = [
			earlier.acceptance?.commit ?? null,
			...this.own(earlier).flatMap((c) => this.ran(c).map((p) => p.commit)),
		];
		const end = ends.find(
			(sha) => sha !== null && sha !== commit && this.r.reaches(sha, commit),
		);
		return end ?? "";
	}

	/** The base of `contract` at `commit` (see the header). */
	baseOf(i: Index, contract: Contract, commit: Rev): Rev {
		if (contract.fix !== null) return this.r.commitOf(`${commit}^`) ?? "";
		const ran = this.ran(contract).find(
			(p) => p.commit === commit && p.base !== null,
		);
		return ran?.base ?? this.before(i, commit);
	}

	/** True when slice `i` is the one open slice built on the branch the caller is on. */
	isBuilding(i: Index): boolean {
		const { branch } = this.r;
		const building = this.feature.slices.filter(
			(s) => s.build_branch === branch && isOpen(s),
		);
		return building.length === 1 && building[0] === this.feature.slices[i];
	}

	/** True when a bare `odin preflight` finds `base`: the commit of the accepted slice
	    before slice `i`, or the first slice's own. */
	isBaseTold(i: Index, base: Rev): boolean {
		const earlier = this.feature.slices[i - 1];
		if (base === "" || earlier === undefined) return base !== "";
		return !isOpen(earlier) && earlier.acceptance?.commit === base;
	}

	/** True when `odin preflight` with no argument works out this very call. */
	isBare(i: Index, { isOnly }: Contract, { base, candidate }: Range): boolean {
		const isHere = this.r.isCallerHere && candidate === this.r.head;
		return isOnly && isHere && this.isBuilding(i) && this.isBaseTold(i, base);
	}

	/** Slice `i`'s `contract` built at `candidate`, on `base` when the caller knows it. */
	built(
		i: Index,
		contract: Contract,
		{ candidate, base }: Pick<Range, "candidate"> & Partial<Range>,
	): Built {
		const file = this.r.open(contract.file);
		const range = {
			candidate,
			base: base ?? this.baseOf(i, contract, candidate),
		};
		return {
			file,
			abs: this.r.abs(contract.file),
			feature: this.feature.slug,
			contract: contract.id,
			...range,
			preflight: this.isBare(i, contract, range)
				? "odin preflight"
				: namedPreflight(file, contract, range),
		};
	}

	/** Every contract slice `i` is judged by at `commit`, each once, with its commit.
	    `base` is its own contract's, when the caller knows it. */
	judged(i: Index, commit: Rev, base?: Rev): Built[] {
		const slice = this.feature.slices[i] as SliceView;
		const own = this.own(slice);
		if (own.length === 0)
			throw unsure(
				`cannot tell which proofs ${this.r.open(slice.file)} owes: it has no Test Contract`,
				"a person gives the slice file its Test Contract, then runs the command again",
			);
		const found = new Map<string, Built>();
		const add = (
			contract: Contract,
			range: Parameters<SliceGate["built"]>[2],
		) =>
			found.set(
				`${contract.id} ${range.candidate}`,
				this.built(i, contract, range),
			);
		for (const contract of own) {
			const { at, since } = this.standing(contract, commit);
			add(contract, { candidate: at, ...(base === undefined ? {} : { base }) });
			for (const c of since) {
				const fix = this.fixOf(c);
				if (fix !== undefined) add(fix, { candidate: c.sha });
			}
		}
		return [...found.values()];
	}

	/** The first step slice `i` owes before it is accepted at `commit`, or null. */
	owing(i: Index, commit: Rev, base?: Rev): Owing | null {
		for (const built of this.judged(i, commit, base)) {
			const step = judgeBuilt(this.r.sliceLook, built);
			if (step !== null) return { step, built };
		}
		return null;
	}

	/** The commit a void slice is accepted again at, or null when no branch holds its
	    work any more: the newest fix commit after its acceptance (accepted at an older one
	    it would stay void), else the newest commit its own preflight ran at, else the head
	    of its build branch. */
	againAt(slice: SliceView): Rev | null {
		const { build_branch: branch } = slice;
		const own =
			branch === undefined ? null : this.r.commitOf(`refs/heads/${branch}`);
		if (own === null) return null;
		const { head } = this.r;
		// The fix may stand on a later slice's branch.
		const tip = head !== null && this.r.reaches(own, head) ? head : own;
		return this.fixAfter(slice, tip) ?? this.ranUpTo(slice, own) ?? own;
	}

	/** The newest fix commit after the slice's acceptance, up to `tip`. */
	fixAfter({ acceptance }: SliceView, tip: Rev): Rev | undefined {
		const from = acceptance?.commit ?? null;
		if (from === null || !this.r.reaches(from, tip)) return undefined;
		return commitsIn(this.r.root, from, tip).findLast(
			(c) => c.reviews.length > 0,
		)?.sha;
	}

	/** The newest preflight commit of a slice whose branch later slices share. */
	ranUpTo(slice: SliceView, tip: Rev): Rev | undefined {
		const isShared = this.feature.slices.some(
			(s) => s !== slice && s.build_branch === slice.build_branch,
		);
		if (!isShared) return undefined;
		return this.own(slice)
			.flatMap((c) => this.ran(c))
			.find((p) => this.r.reaches(p.commit, tip))?.commit;
	}
}
