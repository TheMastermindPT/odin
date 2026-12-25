// hand-merge.ts: what a feature owes after a merge of the target that a person solved by
// hand. Such a merge can lose what a slice built, and no proof made before it says so. One
// question settles it for every slice, language and runner: does the full suite
// (suite.command) pass at the merge, or at a commit above it? The record of `odin queue`
// answers it (suite-runs.mjs), and `odin next`, `odin accept` and `odin status` ask it here.
// Only the newest such merge counts, and only with the work of a slice under it.
//
// The suite does not miss a test the merge lost. So a test file of a slice that is gone or
// changed there is told, with a red suite and with a green one, until a validation that
// passed holds the merge or the file is as it was before.
//
// A project with no suite, or whose record or settings are broken, is told so once and goes
// on: validation runs the suite anyway. So does one whose developer accepted a slice at or
// above the merge without the suite (`--unproven`).
//
// Importable: suiteOwed, suiteOwedBy, suiteStop, SUITE_PROOF, SuiteOwed.

import { isAncestor } from "../skills/_shared/acceptance.mjs";
import {
	judgeSuite,
	readSuiteRuns,
	suiteProofAt,
} from "../skills/_shared/suite-runs.mjs";
import { type Step, suiteStep, Unsure } from "./next-state.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import { workUnder } from "./record-commits.ts";
import type { SliceGate } from "./slice-gate.ts";
import type { Acceptance } from "./status-artifacts.ts";
import { readGit } from "./status-git.ts";
import { type HandMerge, lineOf, newestHandMerge } from "./target-merge.ts";

/** The full suite owed at `tip`: what makes it, or, when it failed, what a person does. */
export type SuiteOwed = {
	readonly isRed: boolean;
	readonly run: string;
	readonly why: string;
	/** `why` without the runs that do not count: the same after one more of them. */
	readonly cause: string;
};

type Told = {
	readonly note: (text: string) => void;
	/** The test files of the slices, and the commits a validation that passed is of. */
	readonly testFiles: readonly string[];
	readonly validated: () => readonly Rev[];
};

type Ask = {
	readonly root: AbsPath;
	readonly tip: Rev;
	/** The commits the slices' work is known at. */
	readonly stands: readonly Rev[];
	/** Those a slice was knowingly accepted at without the suite. */
	readonly waived?: readonly Rev[];
	/** What to say beside the answer; absent for a caller that shows none. */
	readonly told?: Told;
};

/** The suite as a proof the developer may accept without (accept-gate.ts). */
export const SUITE_PROOF = "the full suite after the merge of the target";

/** True for an acceptance without the suite. One without another proof says nothing of it:
    a slice accepted again after a fix keeps the gap it had (accept.ts). */
const isWithoutSuite = (acceptance: Acceptance): boolean =>
	"unproven" in acceptance &&
	acceptance.unproven?.proofs.includes(SUITE_PROOF) === true;

/** The three ways on after the suite `run` failed. */
const waysOn = (run: string): string =>
	[
		"the full suite fails after a merge solved by hand. When the merge lost a slice's code, repair it with git commit --amend while the merge is the last commit, else in a commit on top",
		`when the computer or the environment was the reason, run it again: ${run}`,
		'when a test is red on the target too, odin accept <slice file> --commit <the merge or a commit above it> --unproven "<why>" asks the developer to go on without it',
		"then run odin next again",
	].join("; ");

/** What the suite says of the commits of `merge`..`tip`. A pass at any of them counts; a
    failure only at the work of `tip` itself. */
const suiteAfter = ({ root, tip }: Ask, { sha }: HandMerge) => {
	const proof = suiteProofAt(root, { commit: tip });
	if (proof.state === "broken" || proof.state === "unconfigured") return proof;
	const { runs } = readSuiteRuns(proof.file);
	const { command } = proof;
	const line = [sha, ...lineOf(root, `${sha}..${tip}`)].reverse();
	const judged = line.map((commit) => judgeSuite({ runs, commit, command }));
	if (judged.some(({ state }) => state === "proven"))
		return { ...proof, state: "proven" as const };
	const work = workUnder(root, tip);
	const failed = judged.find(
		({ run }, i) => run !== null && workUnder(root, line[i] ?? "") === work,
	);
	return { ...proof, ...failed };
};

/** What the file `path` holds at `commit`, as git's id of it; null with no such file. */
const blobAt = (root: AbsPath, commit: Rev, path: string): string | null => {
	const run = readGit(root, [
		"rev-parse",
		"--verify",
		"-q",
		`${commit}:${path}`,
	]);
	return run.ok ? run.stdout.trim() : null;
};

/** The test files of the slices that `merge` changed or took away, `<path> (<which>)`, but
    those that are at `tip` what they were before it. */
const touchedTests = ({ root, tip, told }: Ask, merge: HandMerge): string[] =>
	[...new Set(told?.testFiles)]
		.filter((path) => merge.files.includes(path))
		.flatMap((path) => {
			const before = blobAt(root, `${merge.sha}^1`, path);
			const now = blobAt(root, tip, path);
			if (before === null || before === now) return [];
			return [`${path} (${now === null ? "gone" : "changed"})`];
		});

/** Says that the slices' tests `lost` are to be compared, unless a validation that passed
    holds the merge. */
const tellLost = (ask: Ask, { sha }: HandMerge, lost: string): void => {
	const { root, told } = ask;
	if (told === undefined || lost === "") return;
	const isValidated = told
		.validated()
		.some((commit) => isAncestor(root, sha, commit));
	if (!isValidated)
		told.note(
			`the merge ${sha.slice(0, 7)} of the target was solved by hand${lost}`,
		);
};

const LOST = "; the suite does not miss a lost test, so a person compares ";

/** The full suite the feature owes at `ask.tip`, or null (see the header). */
export const suiteOwed = (ask: Ask): SuiteOwed | null => {
	const { root, tip, stands, waived = [] } = ask;
	const merge = newestHandMerge(root, tip, (sha) =>
		stands.some((commit) => isAncestor(root, commit, sha)),
	);
	if (merge === null) return null;
	const { sha, files } = merge;
	const tests = touchedTests(ask, merge);
	const lost = tests.length > 0 ? `${LOST}${tests.join(", ")}` : "";
	const suite = suiteAfter(ask, merge);
	const isSettled =
		suite.state === "proven" ||
		waived.some((commit) => isAncestor(root, sha, commit));
	if (isSettled) {
		tellLost(ask, merge, lost);
		return null;
	}
	const said = `the merge ${sha.slice(0, 7)} of the target was solved by hand in ${files.join(", ")}`;
	if (suite.state !== "owed") {
		const which =
			suite.state === "broken"
				? "whether the full suite passed there cannot be told, since its record or its settings is broken"
				: "no full suite says what it kept";
		ask.told?.note(`${said}, and ${which}: ${suite.why}${lost}`);
		return null;
	}
	const { why, left_out: leftOut, run, next } = suite;
	const isRed = run !== null;
	return {
		isRed,
		run: next ?? "",
		why: `${said}: ${why}${lost}`,
		cause: `${said}: ${why.slice(0, why.length - leftOut.length)}${lost}`,
	};
};

/** The commits of the validations of the gate's feature that passed. One that cannot be
    read proves nothing here: the step after the slices names it (next-state.ts). */
const validatedOf = ({ r, feature }: SliceGate): readonly Rev[] => {
	if (feature.intent === null) return [];
	try {
		return r.chainLook
			.validations(r.open(feature.intent.file))
			.flatMap(({ commit, verdict }) =>
				verdict === "pass" && commit ? [commit] : [],
			);
	} catch (error) {
		if (error instanceof Unsure) return [];
		throw error;
	}
};

/** The same for the feature of `gate`, up to `tip`, with the commands to run as they are
    typed; what there is to say beside it goes to `note`. */
export const suiteOwedBy = (
	gate: SliceGate,
	tip: Rev,
	note = (text: string): void => {
		gate.r.notes.add(text);
	},
): SuiteOwed | null => {
	const { r, feature } = gate;
	const accepted = feature.slices.flatMap(({ acceptance }) =>
		acceptance?.commit ? [{ ...acceptance, commit: acceptance.commit }] : [],
	);
	const ran = feature.slices.flatMap((slice) => gate.ownRan(slice));
	const owed = suiteOwed({
		root: r.root,
		tip,
		stands: [...accepted, ...ran].map(({ commit }) => commit),
		waived: accepted.filter(isWithoutSuite).map((a) => a.commit),
		told: {
			note,
			testFiles: gate.testFiles(),
			validated: () => validatedOf(gate),
		},
	});
	if (owed === null) return null;
	const run = r.fromTop(owed.run);
	return { ...owed, run: owed.isRed ? waysOn(run) : run };
};

/** The step of what it owes at HEAD, or null. */
export const suiteStop = (gate: SliceGate): Step | null => {
	const { head } = gate.r;
	const owed = head === null ? null : suiteOwedBy(gate, head);
	return owed === null ? null : suiteStep(owed);
};
