// slice-gate.ts: which contracts a slice is judged by, at which commit and on which base,
// before it is accepted at a commit; the one answer `odin next` (next-walk.ts) and `odin
// accept` (accept-gate.ts) share, with the preflight call each of them names.
//
//   - The slice's own contract, at the commit. When its newest preflight ran at an earlier
//     commit in the same history, it is judged there instead, but only if every commit
//     after that one was judged too: a fix commit by the `fix<N>` contract that names its
//     review, any other by a passing preflight of a contract of the feature, or it only
//     adds Odin's own records (record-commits.ts). That is the
//     fast lane's combined commit, and a slice accepted again after a fix. A commit nobody
//     judged (an amend, a rebase, one more edit, a merge) brings the slice back to the
//     commit, where it then owes its proofs.
//   - Each `fix<N>` contract with a fix commit since the slice's base, once: at its newest
//     fix commit, on the commit before its first. So one more commit of the round
//     corrects a fix that failed.
//
// The base of a slice's own contract is the one its preflight ran on, else the commit of
// the slice before it (accepted, or its newest preflight) or a fix of earlier work
// accepted after that (fix-base.ts), else for the first slice
// integrationBase. With none of them the base stays "" and the preflight call says in
// words what to fill in: the agent knows its own commits.
//
// Importable: SliceGate, Owing.

import {
	commitsIn,
	type RangeCommit,
	reviewOf,
} from "../skills/_shared/commit-marks.mjs";
import { fixRoundsIn } from "./acceptance-fixes.ts";
import { integrationBase } from "./call-context.ts";
import { acceptedBefore, pastFixes } from "./fix-base.ts";
import { preflightCall } from "./next-parts.ts";
import type { NextReads } from "./next-read.ts";
import { type Built, judgeBuilt, type Step, unsure } from "./next-state.ts";
import type { Rev } from "./packet-types.ts";
import { isRecordCommit } from "./record-commits.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";
import { afterMerges, isTargetWork } from "./target-merge.ts";

/** A Test Contract of the feature and the slice file holding it. */
type Contract = {
	readonly id: string;
	/** Home-relative, as status names it. */
	readonly file: string;
	/** A fix round's contract, with the review it names; null for a slice's own. */
	readonly fix: { readonly review: string | undefined } | null;
};

/** A step owed by a slice, and the contract that owes it. */
export type Owing = { readonly step: Step; readonly built: Built };

type Range = { readonly candidate: Rev; readonly base: Rev };

/** The place of a slice among the feature's. */
type Index = number;

const PASSED = new Set(["acceptable", "uncertain"]);

/** The base of a first slice at `commit`, or "" when nothing tells it. */
const firstBefore = (root: string, commit: Rev): Rev => {
	const found = integrationBase({ root, candidate: commit });
	return "why" in found || found.sha === commit ? "" : found.sha;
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
			}));
		});
	}

	/** The slice's own contracts: those of its file that are no fix round. */
	own({ file }: SliceView): Contract[] {
		return this.contracts.filter((c) => c.file === file && c.fix === null);
	}

	/** Every preflight line of `contract`, newest first. */
	ran({ id, file }: Contract) {
		const { slug: feature } = this.feature;
		return this.r.preflightsOf({
			feature,
			contract: id,
			abs: this.r.abs(file),
		});
	}

	/** Every preflight line of the slice's own contracts that ran on a commit past its
	    base, newest first in each: one run before anything was built shows no work. */
	ownRan(slice: SliceView) {
		return this.own(slice)
			.flatMap((c) => this.ran(c))
			.filter((p) => p.base !== p.commit);
	}

	/** The contract of the fix round `commit` is of, or undefined. */
	fixOf(commit: RangeCommit): Contract | undefined {
		const review = reviewOf(commit);
		return review === null
			? undefined
			: this.contracts.find((c) => c.fix?.review === review);
	}

	/** True when `commit` was judged: a fix by its own contract (asked for apart), any
	    other by a passing preflight of some contract. One that only adds Odin's own records
	    has nothing to judge. */
	isJudged(commit: RangeCommit): boolean {
		if (reviewOf(commit) !== null) return this.fixOf(commit) !== undefined;
		const isPassed = this.contracts.some((contract) => {
			const newest = this.ran(contract).find((p) => p.commit === commit.sha);
			return PASSED.has(newest?.verdict ?? "");
		});
		return isPassed || isRecordCommit(this.r.root, commit.sha);
	}

	/** Where the slice's own contract is judged for `commit` (see the header). */
	standing(contract: Contract, commit: Rev): Rev {
		const ran = this.ran(contract).find((p) =>
			this.r.reaches(p.commit, commit),
		);
		if (ran === undefined) return commit;
		// What a merge of the target brings in is another feature's, never this one's.
		const since = commitsIn(this.r.root, ran.commit, commit).filter(
			(c) => !isTargetWork({ root: this.r.root, commit: c.sha }, commit),
		);
		// A merge is in no such list, so the last one is then another commit.
		const isWhole =
			since.at(-1)?.sha === commit && since.every((c) => this.isJudged(c));
		return isWhole ? ran.commit : commit;
	}

	/** True when a preflight of slice `slice` ran at `commit` or before it. */
	isBuilt(slice: SliceView, commit: Rev): boolean {
		return this.ownRan(slice).some((p) => this.r.reaches(p.commit, commit));
	}

	/** The commit the work before slice `i` ended at, seen from `commit`, or "". One the
	    earlier slice was accepted again at may hold work of slice `i` too: then an older
	    one counts. */
	before(i: Index, commit: Rev): Rev {
		const { slices } = this.feature;
		const [earlier, own] = [slices[i - 1], slices[i]];
		if (earlier === undefined || own === undefined)
			return firstBefore(this.r.root, commit);
		const isEnd = (sha: Rev | null): sha is Rev =>
			sha !== null &&
			sha !== commit &&
			this.r.reaches(sha, commit) &&
			!this.isBuilt(own, sha);
		const end = [
			earlier.acceptance?.commit ?? null,
			...this.ownRan(earlier).map((p) => p.commit),
		].find(isEnd);
		if (end === undefined) return "";
		const accepted = acceptedBefore(slices, i).filter(isEnd);
		return this.startAfter({ base: end, candidate: commit, accepted });
	}

	/** Where the work after `base` starts: the fixes of earlier slices (fix-base.ts) and
	    the merges of the target right after it are no later slice's. */
	startAfter(start: Parameters<typeof pastFixes>[1]): Rev {
		const { root } = this.r;
		const base = pastFixes(root, start);
		return afterMerges(root, { base, candidate: start.candidate });
	}

	/** The base of slice `i`'s own `contract` at `commit` (see the header). */
	baseOf(i: Index, contract: Contract, commit: Rev): Rev {
		const ran = this.ran(contract).find(
			(p) => p.commit === commit && p.base !== null,
		);
		return ran?.base ?? this.before(i, commit);
	}

	/** `contract` built at base..candidate, with the preflight call that names it all: a
	    bare `odin preflight` may work out another slice, or none. */
	built({ id, file: inHome }: Contract, { base, candidate }: Range): Built {
		const file = this.r.open(inHome);
		return {
			file,
			abs: this.r.abs(inHome),
			feature: this.feature.slug,
			contract: id,
			base,
			candidate,
			preflight:
				base === ""
					? `odin preflight --slice-file ${file} --slice ${id} --base <the commit before the work of ${id}> --candidate ${candidate}`
					: preflightCall(file, { base, candidate, slice: id }),
		};
	}

	/** Each fix contract with a commit in base..commit, built from its first to its last. */
	fixesIn({ base, candidate }: Range): Built[] {
		const commits = base === "" ? [] : commitsIn(this.r.root, base, candidate);
		const rounds = Map.groupBy(commits, (c) => this.fixOf(c));
		return [...rounds].flatMap(([fix, [first, ...more]]) => {
			if (fix === undefined || first === undefined) return [];
			const before = this.r.commitOf(`${first.sha}^`) ?? "";
			const { sha } = more.at(-1) ?? first;
			return [this.built(fix, { base: before, candidate: sha })];
		});
	}

	/** Every contract slice `i` is judged by at `commit`, each once, with its commit. */
	judged(i: Index, commit: Rev): Built[] {
		const slice = this.feature.slices[i] as SliceView;
		const own = this.own(slice).map((contract) => {
			const candidate = this.standing(contract, commit);
			const base = this.baseOf(i, contract, candidate);
			return this.built(contract, { base, candidate });
		});
		const [first] = own;
		if (first === undefined)
			throw unsure(
				`cannot tell which proofs ${this.r.open(slice.file)} owes: it has no Test Contract`,
				"a person gives the slice file its Test Contract, then runs the command again",
			);
		return [...own, ...this.fixesIn({ base: first.base, candidate: commit })];
	}

	/** The first step slice `i` owes before it is accepted at `commit`, or null. */
	owing(i: Index, commit: Rev): Owing | null {
		for (const built of this.judged(i, commit)) {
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
		return this.ownRan(slice).find((p) => this.r.reaches(p.commit, tip))
			?.commit;
	}
}
