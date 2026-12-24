// hand-merge.ts: what a feature owes after a merge of the target that a person solved by
// hand. Such a merge can lose what a slice built, and no proof made before it says so. One
// question settles it for every slice, language and runner: does the full suite
// (suite.command) pass at the merge, or at a commit above it? The record of `odin queue`
// answers it (suite-runs.mjs), and `odin next`, `odin accept` and `odin status` ask it here.
// Only the newest such merge counts, and only with the work of a slice under it. The suite
// does not miss a test the merge lost, so the slices' test files edited there are named.
//
// A project with no suite, or one that cannot be told, is told once and goes on: validation
// runs the suite anyway. So does one whose developer accepted a slice at or above the merge
// without a proof (`--unproven`).
//
// Importable: suiteOwed, suiteOwedBy, suiteStop, startAfter, SuiteOwed.

import { isAncestor } from "../skills/_shared/acceptance.mjs";
import {
	judgeSuite,
	readSuiteRuns,
	suiteProofAt,
} from "../skills/_shared/suite-runs.mjs";
import { pastFixes } from "./fix-base.ts";
import { type Step, suiteStep } from "./next-state.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import { changedFiles } from "./packet-writeset.ts";
import { workUnder } from "./record-commits.ts";
import type { SliceGate } from "./slice-gate.ts";
import {
	afterMerges,
	type HandMerge,
	lineOf,
	newestHandMerge,
} from "./target-merge.ts";

/** The full suite owed at `tip`: what makes it, or, when it failed, what a person does. */
export type SuiteOwed = {
	readonly isRed: boolean;
	readonly run: string;
	readonly why: string;
};

type Ask = {
	readonly root: AbsPath;
	readonly tip: Rev;
	/** The commits the slices' work is known at. */
	readonly stands: readonly Rev[];
	/** Those a slice was knowingly accepted at without a proof. */
	readonly waived?: readonly Rev[];
	readonly testFiles?: readonly string[];
	readonly note?: (text: string) => void;
};

const REPAIR =
	"the full suite fails after a merge solved by hand, so the merge may have lost a slice's code: repair it with git commit --amend while the merge is the last commit, else in a commit on top, then run odin next again";

/** What the suite says of the commits of `merge`..`tip`. A pass at any of them counts; a
    failure only at the work of `tip` itself. */
const suiteAfter = ({ root, tip }: Ask, { sha }: HandMerge) => {
	const proof = suiteProofAt(root, { commit: tip });
	if (proof.state === "broken" || proof.state === "unconfigured") return proof;
	const { runs } = readSuiteRuns(proof.file);
	const { command, next } = proof;
	const line = [sha, ...lineOf(root, `${sha}..${tip}`)].reverse();
	const judged = line.map((commit) => judgeSuite({ runs, commit, command }));
	if (judged.some(({ state }) => state === "proven"))
		return { ...proof, state: "proven" as const };
	const work = workUnder(root, tip);
	const failed = judged.find(
		({ run }, i) => run !== null && workUnder(root, line[i] ?? "") === work,
	);
	return { ...proof, next, ...failed };
};

/** The full suite the feature owes at `ask.tip`, or null (see the header). */
export const suiteOwed = (ask: Ask): SuiteOwed | null => {
	const { root, tip, stands, waived = [], testFiles = [] } = ask;
	const isUnder = (sha: Rev): boolean =>
		stands.some((commit) => isAncestor(root, commit, sha));
	const merge = newestHandMerge(root, tip, isUnder);
	if (merge === null) return null;
	if (waived.some((commit) => isAncestor(root, merge.sha, commit))) return null;
	const { sha, files } = merge;
	const told = `the merge ${sha.slice(0, 7)} of the target was solved by hand in ${files.join(", ")}`;
	const suite = suiteAfter(ask, merge);
	if (suite.state === "proven") return null;
	if (suite.state !== "owed") {
		ask.note?.(`${told}, and no full suite says what it kept: ${suite.why}`);
		return null;
	}
	const tests = testFiles.filter((path) => files.includes(path));
	const lost =
		tests.length > 0
			? `; the suite does not miss a lost test, so a person compares ${tests.join(", ")}`
			: "";
	const isRed = suite.run !== null;
	const run = isRed ? REPAIR : (suite.next ?? "");
	return { isRed, run, why: `${told}: ${suite.why}${lost}` };
};

/** The same for the feature of `gate`, up to `tip`. */
export const suiteOwedBy = (gate: SliceGate, tip: Rev): SuiteOwed | null => {
	const { r, feature } = gate;
	const accepted = feature.slices.flatMap(({ acceptance }) =>
		acceptance?.commit ? [{ ...acceptance, commit: acceptance.commit }] : [],
	);
	const ran = feature.slices.flatMap((slice) => gate.ownRan(slice));
	return suiteOwed({
		root: r.root,
		tip,
		stands: [...accepted, ...ran].map(({ commit }) => commit),
		waived: accepted.filter((a) => "unproven" in a).map((a) => a.commit),
		testFiles: gate.testFiles(),
		note: (text) => r.notes.add(text),
	});
};

/** The step of what it owes at HEAD, or null. */
export const suiteStop = (gate: SliceGate): Step | null => {
	const { head } = gate.r;
	const owed = head === null ? null : suiteOwedBy(gate, head);
	return owed === null ? null : suiteStep(owed);
};

/** The newest commit from `merge` on, up to `candidate`, where the suite passed and that no
    commit in files of the later slice leads to: a repair of the merge is not its work. */
const pastRepairs = (
	root: AbsPath,
	{ merge, candidate }: { readonly merge: Rev; readonly candidate: Rev },
	ownFiles: OwnFiles,
): Rev => {
	const proof = suiteProofAt(root, { commit: candidate });
	if (!("file" in proof)) return merge;
	const { runs } = readSuiteRuns(proof.file);
	let passed = merge;
	for (const commit of lineOf(root, `${merge}..${candidate}`)) {
		const changed = changedFiles(root, `${commit}^`, commit);
		if (ownFiles(changed.map(({ path }) => path)).length > 0) break;
		const { state } = judgeSuite({ runs, commit, command: proof.command });
		if (state === "proven") passed = commit;
	}
	return passed;
};

type OwnFiles = (paths: readonly string[]) => readonly string[];

/** Where the work of a later slice starts after `start.base`: the fixes of earlier slices
    (fix-base.ts), the merges of the target right after it and their repairs are none of
    it. `ownFiles` picks the slice's files among some paths. */
export const startAfter = (
	root: AbsPath,
	start: Parameters<typeof pastFixes>[1],
	ownFiles: OwnFiles,
): Rev => {
	const { candidate } = start;
	const base = pastFixes(root, start);
	const merge = afterMerges(root, { base, candidate });
	return merge === base
		? base
		: pastRepairs(root, { merge, candidate }, ownFiles);
};
