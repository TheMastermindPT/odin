// accept-gate.ts: what `odin accept` asks of the proof record before a slice is accepted
// at a commit, by the judgement `odin next` makes of a built slice (next-state.ts
// missingOf): a passing preflight and every red and pin it lists, proven.
//
// Which commit each contract is judged at:
//   - the slice's own contract at the accepted commit. When its newest preflight ran at an
//     earlier commit in the same history, it is judged there instead, but only if every
//     commit after that one was judged too: a fix commit by the `fix<N>` contract that
//     names its review, any other by a passing preflight of a contract of the feature.
//     That is the fast lane's combined commit, and a slice accepted again after a fix. A
//     commit nobody judged (an amend, a rebase, one more edit, a merge) brings the slice
//     back to the accepted commit, where it then owes its proofs;
//   - the `fix<N>` contract of each fix commit from there on, at that fix commit.
// The record is the repository's, not the worktree's: a proof made in any worktree counts.
// One that cannot be read is an Unsure, thrown, never a pass.
//
// The developer may accept without a proof that cannot be made here (`--unproven`), only
// by answering the question this module writes: it names what is missing and why, the
// cycle hook keeps the sha256 of the text that was asked, and only that text with that
// answer counts. An ordinary "Accept" never does.
//
// Importable: missingAt, waiverQuestion, isWaived.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import {
	commitsIn,
	type RangeCommit,
	reviewOf,
} from "../skills/_shared/commit-marks.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { shellLine } from "../skills/_shared/shell-word.mjs";
import { contractSections } from "../skills/_shared/test-contract.mjs";
import { fixRoundsIn } from "./acceptance-fixes.ts";
import { humanAnswerAt } from "./human-answer.ts";
import { type NextReads, readNext } from "./next-read.ts";
import { type Built, type Missing, missingOf, unsure } from "./next-state.ts";

/** A slice file (absolute) to accept at a commit (a full id), and the worktree the call
    is judged in. */
export type AcceptPlace = {
	readonly file: string;
	readonly commit: string;
	readonly worktree: string;
};

/** A Test Contract of the feature, its file, and for a fix round the review it names. */
type Contract = {
	readonly id: string;
	readonly file: string;
	readonly isFix: boolean;
	readonly review: string | undefined;
};

const SLICE_NAME = /^\d+-.*\.md$/;
const PASSED = new Set(["acceptable", "uncertain"]);

const contractsIn = (file: string): Contract[] => {
	const text = readFileSync(file, "utf-8");
	const rounds = new Map(fixRoundsIn(text).map((r) => [r.id, r.review]));
	return contractSections(text).map(({ id }) => ({
		id,
		file,
		isFix: rounds.has(id),
		review: rounds.get(id),
	}));
};

/** What the contracts of one feature are judged with. */
class Gate {
	readonly reads: NextReads;
	readonly place: AcceptPlace;
	readonly feature: string;
	readonly contracts: readonly Contract[];

	constructor(place: AcceptPlace) {
		this.reads = readNext(place.worktree);
		this.place = place;
		const folder = dirname(place.file);
		this.feature = basename(dirname(folder));
		this.contracts = readdirSync(folder)
			.filter((name) => SLICE_NAME.test(name))
			.sort()
			.flatMap((name) => contractsIn(join(folder, name)));
	}

	/** The slice's own contracts: those of its file that are no fix round. */
	own(): Contract[] {
		const found = this.contracts.filter(
			(c) => basename(c.file) === basename(this.place.file) && !c.isFix,
		);
		if (found.length > 0) return found;
		throw unsure(
			`cannot tell which proofs ${this.place.file} owes: it has no Test Contract`,
			"a person gives the slice file its Test Contract, then runs odin accept again",
		);
	}

	/** The contract of the fix round `commit` is, or undefined. */
	fixOf(commit: RangeCommit): Contract | undefined {
		const review = reviewOf(commit);
		return review === null
			? undefined
			: this.contracts.find((c) => c.isFix && c.review === review);
	}

	/** True when `commit` was judged: a fix by its own contract (asked for apart), any
	    other by a passing preflight of some contract. */
	isJudged(commit: RangeCommit): boolean {
		if (reviewOf(commit) !== null) return this.fixOf(commit) !== undefined;
		return this.contracts.some(({ id }) =>
			PASSED.has(
				this.reads.sliceLook.preflightAt(this.feature, id, commit.sha)
					?.verdict ?? "",
			),
		);
	}

	/** The commits after `from` up to the accepted one, or null when they do not end in
	    it (a merge) or one of them was not judged. */
	judgedSince(from: string): readonly RangeCommit[] | null {
		const { commit } = this.place;
		const commits = commitsIn(this.reads.root, from, commit);
		const isWhole =
			commits.at(-1)?.sha === commit && commits.every((c) => this.isJudged(c));
		return isWhole ? commits : null;
	}

	/** Where the slice's own contract is judged, and the commits after that one. */
	standing({ id }: Contract): {
		readonly at: string;
		readonly since: readonly RangeCommit[];
	} {
		const { commit } = this.place;
		const own = this.reads
			.preflightsOf(this.feature, id)
			.find((p) => this.reads.reaches(p.commit, commit))?.commit;
		const since =
			own === undefined || own === commit ? null : this.judgedSince(own);
		if (own !== undefined && since !== null) return { at: own, since };
		return {
			at: commit,
			since: commitsIn(this.reads.root, `${commit}^`, commit).filter(
				(c) => c.sha === commit,
			),
		};
	}

	/** The file as a command typed in the worktree names it. */
	shown(file: string): string {
		const abs = realPosix(file);
		const from = relative(realPosix(this.place.worktree), abs).replaceAll(
			"\\",
			"/",
		);
		return /^(\.\.|[A-Za-z]:|\/)/.test(from) ? abs : from;
	}

	built({ id, file }: Contract, candidate: string): Built {
		const line = this.reads.sliceLook.preflightAt(this.feature, id, candidate);
		const shown = this.shown(file);
		const several = this.contracts.filter((c) => c.file === file).length > 1;
		return {
			file: shown,
			abs: file,
			feature: this.feature,
			contract: id,
			base: line?.base ?? "",
			candidate,
			preflight: shellLine([
				"odin",
				"preflight",
				"--slice-file",
				shown,
				...(several ? ["--slice", id] : []),
				"--candidate",
				candidate,
			]),
		};
	}

	/** Every contract to judge, each once, with its commit. */
	judged(): Built[] {
		const found = new Map<string, Built>();
		const add = (contract: Contract, commit: string) =>
			found.set(`${contract.id} ${commit}`, this.built(contract, commit));
		for (const contract of this.own()) {
			const { at, since } = this.standing(contract);
			add(contract, at);
			for (const commit of since) {
				const fix = this.fixOf(commit);
				if (fix !== undefined) add(fix, commit.sha);
			}
		}
		return [...found.values()];
	}
}

/** Every proof the slice at `place` still owes before it is accepted there; throws an
    Unsure when that cannot be told. */
export const missingAt = (place: AcceptPlace): Missing[] => {
	const gate = new Gate(place);
	return gate
		.judged()
		.flatMap((built) => missingOf(gate.reads.sliceLook, built));
};

const WITHOUT = "Accept without proof";

/** The question the developer answers to accept without `missing`, as AskUserQuestion
    takes it. */
export const waiverQuestion = (
	{ file }: AcceptPlace,
	missing: readonly Missing[],
	why: string,
) => ({
	header: "No proof",
	question: `Slice ${basename(file, ".md")}: no program has seen the proof of ${missing.map((m) => m.name).join(", ")}. It cannot be made here: ${why}. Accept the slice without it?`,
	options: [
		{
			label: WITHOUT,
			description: "The gap and this reason are kept in the acceptance record.",
		},
		{ label: "Do not accept", description: "The slice stays open." },
	],
});

/** True when the latest human answer of the worktree is to that very question, and says
    yes. Throws when the answer cannot be read. */
export const isWaived = (
	{ file, worktree }: AcceptPlace,
	{ question }: ReturnType<typeof waiverQuestion>,
): boolean => {
	const found = humanAnswerAt(file, worktree, Date.now());
	if (found.kind === "problem") throw new Error(found.problem);
	if (found.kind === "none") return false;
	const asked = createHash("sha256").update(question).digest("hex");
	return found.last.questions.some(
		(q) => q.question_sha256 === asked && q.answer === WITHOUT,
	);
};
