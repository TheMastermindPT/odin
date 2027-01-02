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
//     judged (an amend, a rebase, one more edit, a merge of a branch that is not the
//     target) brings the slice back to the commit, where it then owes its proofs. A merge
//     of the target on top of it does not (one solved by hand owes the full suite,
//     hand-merge.ts), but a slice with one inside its work cannot be judged (mergedInside).
//   - Not its own contract, when the developer accepted it and only review fixes void that:
//     then the fix rounds since that acceptance are all it owes (fixedSince), unless a
//     commit since brings its own contract back (owed-commits.ts holds that rule).
//   - Each `fix<N>` contract with a fix commit since the slice's base, once: at its newest
//     fix commit, on the commit before its first, by what ran on that base only. So one
//     more commit of the round corrects a fix that failed.
//   - Each `fix<N>` contract that no commit since its review names, once work came after
//     that review: it is owed, and a person says whether the fix is made (unnamedFixes).
//
// The base of a slice's own contract is the one its preflight ran on, else the commit of
// the slice before it (accepted, or its newest preflight) or a fix of earlier work
// accepted after that (fix-base.ts), else for the first slice integrationBase, or the
// newest accepted slice of another feature on the branch (slice-start.ts), else the
// base its preflight of an earlier commit ran on. With none of them the base stays "" and
// the preflight call says in words what to fill in: the agent knows its own commits.
//
// A flat design is judged the same way, as the one slice of no feature (designGate).
//
// Importable: SliceGate, designGate, Owing.

import {
	governingContract,
	type Unproven,
} from "../skills/_shared/acceptance.mjs";
import {
	commitsIn,
	type RangeCommit,
	reviewOf,
} from "../skills/_shared/commit-marks.mjs";
import {
	contractHash,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { fixRoundsIn, writeSetAt } from "./acceptance-fixes.ts";
import { kept } from "./acceptance-history.ts";
import { integrationBase } from "./call-context.ts";
import { workBefore } from "./fix-base.ts";
import { type FirstWork, preflightCall } from "./next-parts.ts";
import type { NextReads } from "./next-read.ts";
import {
	type Built,
	isBlockOpen,
	judgeBuilt,
	type Step,
	unsure,
} from "./next-state.ts";
import { type Judge, owesProofs } from "./owed-commits.ts";
import type { Rev } from "./packet-types.ts";
import { isRecordCommit, workUnder } from "./record-commits.ts";
import { PASSED } from "./slice-passed.ts";
import {
	acceptedElsewhere,
	branchTrailers,
	hasOwnTrailer,
	type SliceWork,
	sliceWork,
	startAfter,
	startPastOthers,
} from "./slice-start.ts";
import { type SliceView, stoodCommit } from "./status-artifacts.ts";
import {
	broughtIn,
	handMergesIn,
	isTargetWork,
	targetMerges,
	targetMergesIn,
} from "./target-merge.ts";

type Start = Parameters<typeof startAfter>[1];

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

/** Why a fix round cannot be judged yet, and what a person does. */
const haltOf = ({ id, file, fix }: Contract): Built["halt"] => {
	const review = fix?.review;
	if (review === undefined)
		return {
			why: `it names no review in ${file}`,
			settle: `write the line \`Review: <path of the review>\` under Test Contract ${id} in ${file}, then run odin next again`,
		};
	return {
		why: `no commit names ${review}`,
		settle: `a person says which it is. The fix of ${id} is not made yet: /odin:implement ${review}. Or it is made: write \`Review: ${review}\` in the last paragraph of its commit message, beside \`Co-Authored-By:\`, then run odin next again; git commit --amend does it for the last commit, and rewording an older one changes the ids of the commits after it`,
	};
};

/** The base of a first slice at `commit`; null when the repository has no target to tell
    it, or the target holds the commit, "" when git cannot tell. */
const firstBefore = (root: string, commit: Rev): Rev | null => {
	const found = integrationBase({ root, candidate: commit });
	if ("why" in found) return found.hasNoRef === true ? null : "";
	return found.sha === commit ? null : found.sha;
};

/** When the contract in `abs` that holds now was approved (ms), or null when none holds or
    that cannot be told. */
const approvedSince = (abs: string): number | null => {
	try {
		const found = governingContract(abs);
		return found.problem === undefined ? (found.at ?? null) : null;
	} catch {
		return null;
	}
};

/** The slices judged together: a feature's, or the one a flat design is (no slug). */
type Judged = {
	readonly slug: string | null;
	/** The document its validations are of; null for a feature with no intent. */
	readonly intent: { readonly file: string } | null;
	readonly slices: readonly Pick<
		SliceView,
		"file" | "acceptance" | "build_branch"
	>[];
};
type JudgedSlice = Judged["slices"][number];

/** The judged contracts of one feature's slices. */
export class SliceGate {
	readonly r: NextReads;
	readonly feature: Judged;
	readonly contracts: readonly Contract[];
	readonly trailers = new Map<Rev, readonly string[]>();
	readonly starts = new Map<string, ReturnType<typeof startPastOthers>>();
	/** The merge-base that each start pastOthers told was worked out from. */
	readonly targets = new Map<Rev, Rev>();

	constructor(r: NextReads, feature: Judged) {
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
	own({ file }: Pick<JudgedSlice, "file">): Contract[] {
		return this.contracts.filter((c) => c.file === file && c.fix === null);
	}

	/** The test files the contracts name, the fix rounds' too. */
	testFiles(): string[] {
		return this.contracts.flatMap(({ id, file }) =>
			parseTestContract(this.r.textOf(file), id).behaviors.flatMap(
				({ tests }) => tests.map(({ path }) => path),
			),
		);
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
	ownRan(slice: JudgedSlice) {
		return this.own(slice)
			.flatMap((c) => this.ran(c))
			.filter((p) => p.base !== p.commit);
	}

	/** The base the slice's newest preflight at `commit`, or at a commit before it, ran on;
	    null when none did on a commit before its own. */
	ranOn(slice: JudgedSlice, commit: Rev): Rev | null {
		const { reaches } = this.r;
		const ran = this.ownRan(slice).find(
			(p) =>
				p.base !== null &&
				reaches(p.base, p.commit) &&
				reaches(p.commit, commit),
		);
		return ran?.base ?? null;
	}

	/** True when a preflight of the slice ran at `commit` or before it. */
	isBuilt(slice: JudgedSlice, commit: Rev): boolean {
		return this.ownRan(slice).some((p) => this.r.reaches(p.commit, commit));
	}

	/** isBuilt, or with no such preflight: the slice was accepted at `commit` or before it, or
	    a commit up to there has its trailer. The trailers are read once for a commit. */
	holdsWork(slice: JudgedSlice, commit: Rev): boolean {
		if (this.isBuilt(slice, commit)) return true;
		const accepted = slice.acceptance?.commit ?? null;
		if (accepted !== null && this.r.reaches(accepted, commit)) return true;
		const { names } = this.workOf(slice);
		return kept(this.trailers, commit, () =>
			branchTrailers(this.r.root, commit),
		).some((value) => names.includes(value));
	}

	/** What next-parts.ts firstBase asks of a first slice at `commit`; `id` is the contract
	    its preflight call names, else its own first one. */
	firstWork(slice: JudgedSlice, commit: Rev, id?: string): FirstWork {
		const { file } = slice;
		const named = () => id ?? this.own(slice)[0]?.id ?? "<its contract>";
		return {
			isBuilt: () => this.isBuilt(slice, commit),
			ranOn: () => this.ranOn(slice, commit),
			pastOthers: (base) => this.pastOthers(slice, { base, candidate: commit }),
			preflight: () =>
				this.built(
					{ id: named(), file, fix: null },
					{ base: "", candidate: commit },
				).preflight,
		};
	}

	/** Where a first slice with the merge-base `base` starts after the accepted slices of
	    other features on its branch (slice-start.ts), or null. Told once for a range. */
	pastOthers(slice: JudgedSlice, { base, candidate }: Range) {
		return kept(this.starts, `${slice.file}\0${base}\0${candidate}`, () => {
			const { parts } = this.r.read;
			const accepted = acceptedElsewhere(parts.features, this.feature.slug);
			if (accepted.size === 0) return null;
			const own = [
				...this.ownRan(slice).map((p) => p.commit),
				slice.acceptance?.commit ?? "",
			];
			const others = { accepted, own, work: this.workOf(slice) };
			const range = { base, candidate };
			const start = startPastOthers(this.r.root, range, others);
			if (start !== null) this.targets.set(start.sha, base);
			return start;
		});
	}

	/** The base of a first slice at `commit`: firstBefore, or the start pastOthers tells,
	    when a commit follows it. */
	firstStart(slice: JudgedSlice, commit: Rev): Rev | null {
		const base = firstBefore(this.r.root, commit);
		if (base === null || base === "") return base;
		const start = this.pastOthers(slice, { base, candidate: commit });
		return start === null || start.sha === commit ? base : start.sha;
	}

	/** `start`, or the older `base` while a review that found blockers in between waits for
	    a clear one: from `start` on no later step would see it. */
	seenFrom(start: Rev, { base, candidate }: Range): Rev {
		if (start === base) return base;
		const range = { base, until: start, head: this.r.head ?? candidate };
		return isBlockOpen(this.r.chainLook, range) ? base : start;
	}

	/** The same for the `start` of a first slice: its older base is the merge-base. */
	seenFirst(start: Rev, candidate: Rev): Rev {
		const base = this.targets.get(start) ?? start;
		return this.seenFrom(start, { base, candidate });
	}

	/** The contract of the fix round `commit` is of, or undefined. */
	fixOf(commit: RangeCommit): Contract | undefined {
		const review = reviewOf(commit);
		return review === null
			? undefined
			: this.contracts.find((c) => c.fix?.review === review);
	}

	/** True when `commit` was judged: a fix by its own contract (asked for apart), any
	    other by a passing preflight of some slice's own contract. One that only adds Odin's
	    own records has nothing to judge. */
	isJudged(commit: RangeCommit): boolean {
		if (reviewOf(commit) !== null) return this.fixOf(commit) !== undefined;
		const own = this.contracts.filter(({ fix }) => fix === null);
		return (
			own.some((contract) => this.isPassedAt(contract, commit.sha)) ||
			isRecordCommit(this.r.root, commit.sha)
		);
	}

	/** True when the newest preflight of `contract` at `sha` passed. */
	isPassedAt(contract: Contract, sha: Rev): boolean {
		const newest = this.ran(contract).find((p) => p.commit === sha);
		return PASSED.has(newest?.verdict ?? "");
	}

	/** Where the slice's own contract is judged for `commit` (see the header). */
	standing(contract: Contract, commit: Rev): Rev {
		const ran = this.ran(contract).find((p) =>
			this.r.reaches(p.commit, commit),
		);
		if (ran === undefined) return commit;
		const { root } = this.r;
		// What a merge of the target brings in is another feature's, never this one's.
		const since = commitsIn(root, ran.commit, commit).filter(
			(c) => !isTargetWork({ root, commit: c.sha }, commit),
		);
		// A merge is in no such list. What one of the target may have lost the full suite says
		// (hand-merge.ts); one of another branch brings the slice back when it is the commit
		// itself, or holds edits made by hand.
		const isWhole =
			(since.at(-1)?.sha === commit || targetMerges(root, commit) !== null) &&
			since.every((c) => this.isJudged(c)) &&
			handMergesIn(root, { base: ran.commit, tip: commit }).length === 0;
		return isWhole ? ran.commit : commit;
	}

	/** The commit the work before slice `i` ended at, seen from `commit`, or "". One the
	    earlier slice was accepted again at may hold work of slice `i` too: then an older
	    one counts. When each of them does, slice `i` was built first: then it starts where
	    its own preflight did, else after the slice before that one, else at the target. */
	before(i: Index, commit: Rev): Rev {
		const own = this.feature.slices[i] as JudgedSlice;
		return i === 0
			? (this.firstStart(own, commit) ?? this.ranOn(own, commit) ?? "")
			: this.beforeFrom(i, i - 1, commit);
	}

	/** before for slice `i`, told by slice `j` and those before it. */
	beforeFrom(i: Index, j: Index, commit: Rev): Rev {
		const { slices } = this.feature;
		const own = slices[i] as JudgedSlice;
		const earlier = slices[j];
		if (earlier === undefined) return this.firstStart(own, commit) ?? "";
		const isOnWay = this.onWayTo(commit);
		const isEnd = (sha: Rev | null): sha is Rev =>
			isOnWay(sha) && !this.holdsWork(own, sha);
		const ends = [
			earlier.acceptance?.commit ?? null,
			...this.ownRan(earlier).map((p) => p.commit),
		];
		const base = ends.find(isEnd);
		if (base !== undefined) return this.startPast(i, base, commit);
		if (!ends.some(isOnWay)) return "";
		const ran = this.ranOn(own, commit);
		return isEnd(ran) ? ran : this.beforeFrom(i, j - 1, commit);
	}

	/** Tells whether a commit is before `commit` in its history. */
	onWayTo(commit: Rev) {
		return (sha: Rev | null): sha is Rev =>
			sha !== null && sha !== commit && this.r.reaches(sha, commit);
	}

	/** Where slice `i` starts after `base`, a commit without work of it. Only fixes and
	    records are stepped over from there. */
	startPast(i: Index, base: Rev, commit: Rev): Rev {
		const { slices } = this.feature;
		const own = slices[i] as JudgedSlice;
		const { accepted, isAllStood } = workBefore(slices, i);
		const onWay = accepted
			.filter(this.onWayTo(commit))
			.filter((sha) => !this.isBuilt(own, sha));
		const start = { base, candidate: commit, accepted: onWay, isAllStood };
		return this.startAfter(own, start);
	}

	/** Where the work of the slice in `file` after `start.base` starts (slice-start.ts). */
	startAfter(slice: Pick<JudgedSlice, "file">, start: Start): Rev {
		return startAfter(this.r.root, start, this.workOf(slice));
	}

	/** What tells the commits of the slice in `file` (slice-start.ts). */
	workOf({ file }: Pick<JudgedSlice, "file">): SliceWork {
		const { slug } = this.feature;
		return sliceWork({ slug, file, text: this.r.textOf(file) });
	}

	/** Why the work base..candidate cannot be judged: a merge of the target stands inside it,
	    so every file the target changed would count as the slice's. Undefined for work that
	    passed its preflight, and where the base holds the target's side. A merge that no
	    commit of the slice comes before is not inside: `base` is then of an older check. */
	mergedInside(contract: Contract, { base, candidate }: Range): Built["halt"] {
		const { root, reaches, commitOf, open } = this.r;
		const isPassed = this.ran(contract).some(
			(p) => p.commit === candidate && PASSED.has(p.verdict),
		);
		if (isPassed || base === "") return undefined;
		const merge = targetMergesIn(root, { base, tip: candidate }).find(
			(sha) => !reaches(commitOf(`${sha}^2`) ?? sha, base),
		);
		if (merge === undefined) return undefined;
		const start = this.startAfter(contract, { base, candidate, accepted: [] });
		if (start !== base)
			return {
				why: `it was checked from ${base.slice(0, 7)}, before the merge of the target that its work starts after`,
				settle: `check it from there, then run odin next again: ${this.built(contract, { base: start, candidate }).preflight}`,
			};
		const last = workUnder(root, commitOf(`${merge}^1`) ?? merge);
		return {
			why: `the merge ${merge.slice(0, 7)} of the target stands inside its work`,
			settle: `the target is merged only between slices. The developer accepts this one at its last commit before the merge, with odin accept ${open(contract.file)} --commit ${last}: what comes after is then no part of it. Or, when it has work after the merge too, its commits are rebased onto the target. Then run odin next again`,
		};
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
	built(
		{ id, file: inHome, fix }: Contract,
		{ base, candidate }: Range,
	): Built {
		const file = this.r.open(inHome);
		return {
			file,
			abs: this.r.abs(inHome),
			feature: this.feature.slug,
			contract: id,
			base,
			candidate,
			isFix: fix !== null,
			preflight:
				base === ""
					? `odin preflight --slice-file ${file} --slice ${id} --base <the commit before the work of ${id}> --candidate ${candidate}`
					: preflightCall(file, { base, candidate, slice: id }),
		};
	}

	/** Each fix contract that one of `commits` (commitsOf) names, built from its first to
	    its last. */
	fixesIn(commits: readonly RangeCommit[]): Built[] {
		const rounds = Map.groupBy(commits, (c) => this.fixOf(c));
		return [...rounds].flatMap(([fix, [first, ...more]]) => {
			if (fix === undefined || first === undefined) return [];
			const before = this.r.commitOf(`${first.sha}^`) ?? "";
			const { sha } = more.at(-1) ?? first;
			return [this.built(fix, { base: before, candidate: sha })];
		});
	}

	/** The fix rounds' contracts in the slice's file. */
	roundsOf({ file }: JudgedSlice): Contract[] {
		return this.contracts.filter((c) => c.file === file && c.fix !== null);
	}

	/** The commit the review file `review` says it reviewed, or null. */
	reviewedBy(review: string | undefined): Rev | null {
		const at =
			review === undefined ? undefined : this.r.reviewAt(review)?.commit;
		return at === undefined ? null : this.r.commitOf(at);
	}

	/** The commits of the range, oldest first, after those before its base that name a round
	    of the slice: once the target has a fix too, the base comes after it. */
	commitsOf(slice: JudgedSlice, { base, candidate }: Range): RangeCommit[] {
		if (base === "") return [];
		const { root } = this.r;
		const commits = commitsIn(root, base, candidate);
		const known = new Set(commits.map((c) => c.sha));
		const earlier = this.roundsOf(slice).flatMap(({ fix }) => {
			const reviewed = this.reviewedBy(fix?.review);
			if (reviewed === null) return [];
			return commitsIn(root, reviewed, candidate)
				.filter((c) => c.reviews[0] === fix?.review)
				.filter((c) => !known.has(c.sha));
		});
		return [...earlier, ...commits];
	}

	/** The fix rounds of the slice that none of `commits` (commitsOf) names although work
	    came after their review. That does not say a fix exists; if one does, nothing tells
	    which commit to judge it at. So a person says which it is. */
	unnamedFixes(
		slice: JudgedSlice,
		range: Range,
		commits: readonly RangeCommit[],
	): Built[] {
		if (range.base === "") return [];
		const named = new Set(commits.map((c) => this.fixOf(c)));
		return this.roundsOf(slice)
			.filter((c) => !named.has(c))
			.filter((c) => this.isFixDue(c.fix?.review, range.candidate))
			.map((c) => ({ ...this.built(c, range), halt: haltOf(c) }));
	}

	/** True when `commit` has work made after the review: neither what a merge of the
	    target brought, nor a commit of Odin's own records. A review that is not in the
	    history of `commit`, nor after it (a rebase), tells nothing, so a person is asked. */
	isFixDue(review: string | undefined, commit: Rev): boolean {
		const { root } = this.r;
		const reviewed = this.reviewedBy(review);
		if (reviewed === null) return true;
		if (this.r.reaches(commit, reviewed)) return false;
		if (!this.r.reaches(reviewed, commit)) return true;
		return commitsIn(root, reviewed, commit)
			.filter((c) => reviewOf(c) === null)
			.filter((c) => !isTargetWork({ root, commit: c.sha }, commit))
			.some(({ sha }) => !isRecordCommit(root, sha));
	}

	/** The preflights of `contract` that judged it as it holds now: since its approval, and
	    of the same promises. None when no approval holds or none can be told. */
	ranNow(contract: Contract) {
		const { id, file } = contract;
		const since = approvedSince(this.r.abs(file));
		const hash = contractHash(this.r.textOf(file), id);
		return since === null
			? []
			: this.ran(contract)
					.filter(({ at }) => Date.parse(at) >= since)
					.filter((p) => p.contract === null || p.contract === hash);
	}

	/** Tells whether a commit is in a range that a passing preflight of the slice's own
	    contracts, as they hold now, judged. One that kept no base tells no range. */
	rangesOf(slice: JudgedSlice): (sha: Rev) => boolean {
		const { reaches } = this.r;
		const ranges = this.own(slice).flatMap((contract) =>
			this.ranNow(contract).flatMap(({ base, commit }) =>
				base !== null && this.isPassedAt(contract, commit)
					? [{ base, commit }]
					: [],
			),
		);
		return (sha) =>
			ranges.some(
				({ base, commit }) => reaches(sha, commit) && !reaches(sha, base),
			);
	}

	/** What tells whose the commits after an acceptance of `slice` are (owed-commits.ts). */
	judgeOf(slice: JudgedSlice): Judge {
		const { root, home } = this.r;
		const known = (one: JudgedSlice) => ({
			hasTrailer: hasOwnTrailer(root, this.workOf(one)),
			writeSet: writeSetAt(root, home, one.file),
		});
		return {
			slice: known(slice),
			others: this.feature.slices
				.filter((other) => other !== slice)
				.map((other) => ({
					...known(other),
					isInRange: this.rangesOf(other),
				})),
			isFixJudged: (commit) => this.fixOf(commit) !== undefined,
		};
	}

	/** The commits of the range but those that the target brought in. */
	ownCommits({ base, candidate }: Range): RangeCommit[] {
		const { root } = this.r;
		const isTheirs = broughtIn(root, { base, tip: candidate });
		return commitsIn(root, base, candidate).filter(({ sha }) => !isTheirs(sha));
	}

	/** True when the range holds only merges and what the target brought in: the target may
	    hold the feature's work by now, and the branch may have moved on to that merge. */
	hasNoWork(range: Range): boolean {
		const { base, candidate: tip } = range;
		return (
			this.r.reaches(base, tip) &&
			this.ownCommits(range).length === 0 &&
			handMergesIn(this.r.root, { base, tip }).length === 0
		);
	}

	/** True when no commit of the range brings the proofs of `slice` back. */
	isUntouched(slice: JudgedSlice, range: Range): boolean {
		const { base, candidate: tip } = range;
		if (handMergesIn(this.r.root, { base, tip }).length > 0) return false;
		const judge = this.judgeOf(slice);
		return !this.ownCommits(range).some((c) => owesProofs(judge, c));
	}

	/** The commit the developer accepted `slice` at, when only review fixes void that since
	    and nothing else of its own came after it up to `commit`; else null. */
	fixedSince(slice: JudgedSlice, commit: Rev): Rev | null {
		const from = slice.acceptance?.state === "void" ? stoodCommit(slice) : null;
		if (from === null || from === commit) return null;
		if (!this.r.reaches(from, commit)) return null;
		return this.isUntouched(slice, { base: from, candidate: commit })
			? from
			: null;
	}

	/** The proofs slice `i` was accepted without, when it is accepted again at `commit` and
	    does not owe its own any more: the gap stays. */
	keptGap(i: Index, commit: Rev): Unproven | undefined {
		const slice = this.feature.slices[i] as JudgedSlice;
		const { acceptance } = slice;
		return acceptance?.state === "void" &&
			this.fixedSince(slice, commit) !== null
			? acceptance.unproven
			: undefined;
	}

	/** What a slice accepted at `from` owes when only review fixes void that: the fix rounds
	    with a commit since. Its own tests were accepted, and are not asked for again. */
	judgedFixes(slice: JudgedSlice, range: Range): Built[] {
		const commits = this.commitsOf(slice, range);
		const since = commitsIn(this.r.root, range.base, range.candidate);
		const rounds = new Set(since.map((c) => this.fixOf(c)));
		return [
			...this.unnamedFixes(slice, range, commits),
			...this.fixesIn(commits.filter((c) => rounds.has(this.fixOf(c)))),
		];
	}

	/** Every contract slice `i` is judged by at `commit`, each once, with its commit; of its
	    own ones only `only`, when that is one of them. */
	judged(i: Index, commit: Rev, only?: string): Built[] {
		const slice = this.feature.slices[i] as JudgedSlice;
		const from = this.fixedSince(slice, commit);
		return from === null
			? this.judgedWhole(i, commit, only)
			: this.judgedFixes(slice, { base: from, candidate: commit });
	}

	judgedWhole(i: Index, commit: Rev, only: string | undefined): Built[] {
		const slice = this.feature.slices[i] as JudgedSlice;
		const all = this.own(slice);
		const named = all.filter(({ id }) => id === only);
		const own = (named.length > 0 ? named : all).map((contract) => {
			const candidate = this.standing(contract, commit);
			const base = this.baseOf(i, contract, candidate);
			const halt = this.mergedInside(contract, { base, candidate });
			const built = this.built(contract, { base, candidate });
			return halt === undefined ? built : { ...built, halt };
		});
		const [first] = own;
		if (first === undefined)
			throw unsure(
				`cannot tell which proofs ${this.r.open(slice.file)} owes: it has no Test Contract`,
				"a person gives the slice file its Test Contract, then runs the command again",
			);
		const range = { base: first.base, candidate: commit };
		const commits = this.commitsOf(slice, range);
		return [
			...this.unnamedFixes(slice, range, commits),
			...own,
			...this.fixesIn(commits),
		];
	}

	/** The first step slice `i` owes before it is accepted at `commit`, or null (`only` as
	    judged takes it). */
	owing(i: Index, commit: Rev, only?: string): Owing | null {
		for (const built of this.judged(i, commit, only)) {
			const step = judgeBuilt(this.r.sliceLook, built);
			if (step !== null) return { step, built };
		}
		return null;
	}

	/** The commit a void slice is accepted again at, or null when no branch holds its
	    work any more: the newest fix commit after its acceptance (accepted at an older one
	    it would stay void), else the newest commit its own preflight ran at, else the head
	    of its build branch. */
	againAt(slice: JudgedSlice): Rev | null {
		const { acceptance, build_branch: branch } = slice;
		if (acceptance?.state === "void" && acceptance.fix_commit !== undefined)
			return acceptance.fix_commit;
		const own =
			branch === undefined ? null : this.r.commitOf(`refs/heads/${branch}`);
		if (own === null) return null;
		const { head } = this.r;
		// The fix may stand on a later slice's branch.
		const tip = head !== null && this.r.reaches(own, head) ? head : own;
		return this.fixAfter(slice, tip) ?? this.ranUpTo(slice, own) ?? own;
	}

	/** The newest fix commit after the slice's acceptance, up to `tip`. */
	fixAfter({ acceptance }: JudgedSlice, tip: Rev): Rev | undefined {
		const from = acceptance?.commit ?? null;
		if (from === null || !this.r.reaches(from, tip)) return undefined;
		return commitsIn(this.r.root, from, tip).findLast(
			(c) => c.reviews.length > 0,
		)?.sha;
	}

	/** The newest preflight commit of a slice whose branch later slices share. */
	ranUpTo(slice: JudgedSlice, tip: Rev): Rev | undefined {
		const isShared = this.feature.slices.some(
			(s) => s !== slice && s.build_branch === slice.build_branch,
		);
		if (!isShared) return undefined;
		return this.ownRan(slice).find((p) => this.r.reaches(p.commit, tip))
			?.commit;
	}
}

/** The gate of the flat design at `file` (home-relative): its one slice is number 0. */
export const designGate = (r: NextReads, file: string): SliceGate =>
	new SliceGate(r, { slug: null, intent: { file }, slices: [{ file }] });
