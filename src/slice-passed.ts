// slice-passed.ts: whether the fast lane goes on past a built slice before the developer
// accepts it, as far as `odin status` can tell without running preflight's check, and the
// lane its documents say. The scope document's `lane:`, the slice's `lane:` when present
// and its `Lane:` line must all say fast; a missing or unreadable one is not fast. `odin
// next` (next-read.ts) adds the lane of the range itself.
//
// A slice is passed only when the proof record shows it proven: its one Test Contract has
// a passing preflight at the slice's candidate (slice-candidate.ts), or with only commits
// of Odin's own records after it, and at that commit every behavior that owes a proof has
// one and no run of it that failed, and every test that preflight says only a run can tell
// has its green one (proof-read.ts greenAt, which `odin next` and `odin accept` ask too).
// Anything else (several contracts, a record that cannot be read, a run of a test the
// contract does not name) is not passed, so status names the built slice, never the next.
//
// Importable: docAt, laneSaid, isSaidFast, isPassedIn, candidateReads, commitIn,
// PASSED, Doc.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { splitFrontmatter } from "../skills/_shared/frontmatter.mjs";
import {
	type ContractBehavior,
	contractSections,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { fixRoundsIn } from "./acceptance-fixes.ts";
import { contractNames } from "./contract-name.ts";
import { runGit } from "./git.ts";
import { suiteOwed } from "./hand-merge.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import { type ProofRead, type Run, readProof } from "./proof-read.ts";
import { PROVEN } from "./proof-show.ts";
import { workUnder } from "./record-commits.ts";
import { type CandidateReads, sliceCandidate } from "./slice-candidate.ts";
import type { FeatureView, SliceView } from "./status-artifacts.ts";
import { targetMerges } from "./target-merge.ts";

/** A markdown document read: its frontmatter fields and body; null when unreadable. */
export type Doc = {
	readonly fm: { readonly [field: string]: string };
	readonly body: string;
};

/** The document at `abs`, or null when it cannot be read. */
export const docAt = (abs: string): Doc | null => {
	try {
		return splitFrontmatter(readFileSync(abs, "utf-8").replace(/^\uFEFF/, ""));
	} catch {
		return null;
	}
};

const LANE_LINE = /^[\s>*_-]*Lane[*_]*\s*:[\s*_]*([A-Za-z]+)/m;

/** Each signal of `slice` under the scope document `scope`, as `<signal>: <lane>`. */
export const laneSaid = (scope: Doc | null, slice: Doc | null): string[] => {
	const from = [`intent lane: ${scope?.fm.lane ?? "missing"}`];
	if (slice?.fm.lane !== undefined) from.push(`slice lane: ${slice.fm.lane}`);
	const line = slice === null ? null : LANE_LINE.exec(slice.body);
	from.push(`slice Lane: line: ${line?.[1]?.toLowerCase() ?? "missing"}`);
	return from;
};

/** True when every signal says fast. */
export const isSaidFast = (from: readonly string[]): boolean =>
	from.every((f) => f.endsWith(": fast"));

/** The commit `ref` names in `cwd`, or null. */
export const commitIn = (cwd: string, ref: string): string | null => {
	const run = runGit(cwd, [
		"rev-parse",
		"--verify",
		"--quiet",
		`${ref}^{commit}`,
	]);
	return run.ok ? run.stdout.trim() : null;
};

/** The verdicts of a preflight that lets the work go on. */
export const PASSED: ReadonlySet<string> = new Set(["acceptable", "uncertain"]);

/** A feature, the folder its `.odin/` is read under and the worktree its commits are in. */
type In = {
	readonly root: AbsPath;
	readonly home: AbsPath;
	readonly feature: FeatureView;
};

type Proof = Exclude<ProofRead, { readonly broken: unknown }>;

/** The one contract of a slice file that is no fix round, or null. */
const ownContractOf = (abs: string): string | null => {
	try {
		const text = readFileSync(abs, "utf-8");
		const rounds = new Set(fixRoundsIn(text).map(({ id }) => id));
		const own = contractSections(text).filter(({ id }) => !rounds.has(id));
		return own.length === 1 ? (own[0]?.id ?? null) : null;
	} catch {
		return null;
	}
};

/** What the rule of a slice's candidate (slice-candidate.ts) reads, out of the proof
    record and the slice files. */
export const candidateReads = (
	{ root, home, feature }: In,
	proof: Proof,
): CandidateReads => {
	const nameOf = contractNames({ home, parts: { features: [feature] } });
	return {
		slices: feature.slices,
		preflightsOf: ({ file }) => {
			const abs = join(home, file);
			const contract = ownContractOf(abs);
			return contract === null
				? []
				: proof.preflightsOf(nameOf({ feature: feature.slug, contract, abs }));
		},
		reaches: (commit, tip) => isAncestor(root, commit, tip),
	};
};

/** True when `runs` prove `behavior`, every test of it that ran, or it is a plain pin,
    which owes no proof but the green run its preflight line may name (`unread`). */
const isShown = (behavior: ContractBehavior, runs: readonly Run[]): boolean => {
	const { id, pin, refactorPin } = behavior;
	if (pin && !refactorPin) return true;
	const kind = refactorPin ? "pin" : "red";
	const own = runs.filter((run) => run.behaviour === id && run.kind === kind);
	return own.length > 0 && own.every((run) => run.state === PROVEN.text);
};

/** The commit of the slice's newest preflight when its candidate holds no work past it,
    merges of the target on top aside; else null: that work owes its own. Null too while a
    merge solved by hand owes the full suite (hand-merge.ts). */
const judgedAt = (at: In, slice: SliceView, proof: Proof): Rev | null => {
	const { root, feature } = at;
	const head = commitIn(root, `refs/heads/${slice.build_branch ?? ""}`);
	if (head === null) return null;
	const reads = candidateReads(at, proof);
	const found = sliceCandidate(reads, {
		index: feature.slices.indexOf(slice),
		head: targetMerges(root, head)?.work ?? head,
	});
	if ("why" in found) return null;
	const stands = reads.preflightsOf(slice).map(({ commit }) => commit);
	if (suiteOwed({ root, tip: head, stands }) !== null) return null;
	const work = workUnder(root, found.sha);
	const isHere = ({ commit }: { readonly commit: Rev }): boolean =>
		reads.reaches(commit, found.sha) && workUnder(root, commit) === work;
	return reads.preflightsOf(slice).find(isHere)?.commit ?? null;
};

/** True when the preflight of the contract at the commit `ran` passes, and each test it says
    only a run can tell has its green one there. */
const isPreflightMet = (
	proof: Proof,
	ran: Parameters<Proof["greenAt"]>[0],
): boolean => {
	const preflight = proof.preflightAt(ran);
	if (preflight === null || !PASSED.has(preflight.verdict)) return false;
	const isGreen = (test: string) => proof.greenAt(ran, test) === PROVEN.text;
	return preflight.unread?.every(isGreen) ?? false;
};

/** True when the proof record shows the slice, whose file holds `text`, proven. */
const isProven = (at: In, slice: SliceView, text: string): boolean => {
	const { root, home, feature } = at;
	const ids = contractSections(text).map((section) => section.id);
	const proof = readProof(root);
	if (ids.length !== 1 || "broken" in proof) return false;
	const commit = judgedAt(at, slice, proof);
	if (commit === null) return false;
	const contract = ids.join();
	const nameOf = contractNames({ home, parts: { features: [feature] } });
	const abs = join(home, slice.file);
	const ran = { ...nameOf({ feature: feature.slug, contract, abs }), commit };
	if (!isPreflightMet(proof, ran)) return false;
	const runs = proof.runsAt(ran);
	return parseTestContract(text, contract).behaviors.every((b) =>
		isShown(b, runs),
	);
};

/** Whether the fast lane goes on past the built `slice` of the feature (see the header). */
export const isPassedIn = (at: In, slice: SliceView): boolean => {
	const { home, feature } = at;
	if (feature.intent === null) return false;
	const file = join(home, slice.file);
	const intent = docAt(join(home, feature.intent.file));
	if (!isSaidFast(laneSaid(intent, docAt(file)))) return false;
	try {
		return isProven(at, slice, readFileSync(file, "utf-8"));
	} catch {
		return false;
	}
};
