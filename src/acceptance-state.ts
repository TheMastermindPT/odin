// acceptance-state.ts: what `odin status` says about the human acceptance of each slice,
// from its records (skills/_shared/acceptance.mjs) and git, read-only:
//   accepted  the latest record holds: it names the contract that governs now, its commit
//             is in the history of HEAD or of a branch the feature was built on, and no
//             deep-review fix commit that reaches the slice (acceptance-fixes.ts) came
//             after it. Also a settled slice: its build branch no longer exists and HEAD
//             is elsewhere, so a squash merge never takes an acceptance back;
//   void      the contract changed or was approved again, the commit is no longer in that
//             history while the build branch lives on (amended, rebased, reset), or such
//             a fix commit came after it;
//   broken    a record, the approval or the history cannot be read: never another state;
//   awaiting  no record, the contract is approved, the slice's `build_branch` still exists
//             and a preflight log shows a built candidate.
// Any other slice has no acceptance state: one not built yet, or one finished before
// acceptances were recorded.
//
// The build branches of a slice are its `build_branch:` and the one its record kept. The
// next slice, or a fix, may land on a later slice's branch, so a commit is looked for, and
// fix commits are read, on every build branch of the feature and on HEAD. A slice with
// none known is settled once HEAD is on a branch, and void while HEAD is still detached.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	type AcceptanceRecord,
	acceptanceRecords,
	governingContract,
	isAncestor,
	latestAcceptance,
} from "../skills/_shared/acceptance.mjs";
import { DETACHED } from "../skills/_shared/cycles.mjs";
import { contractSections } from "../skills/_shared/test-contract.mjs";
import { evidenceDirs } from "../skills/_shared/validate-artifact.mjs";
import { fixReader } from "./acceptance-fixes.ts";
import { gitProblem } from "./git.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import {
	type Acceptance,
	type Artifacts,
	approvalState,
	type Broken,
	type FeatureView,
	isApproved,
	type SliceView,
} from "./status-artifacts.ts";
import { type Repo, readGit } from "./status-git.ts";

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The local branches and HEAD of a worktree, read once and only when asked. */
class Tips {
	readonly root: AbsPath;
	/** The checked-out branch, or null when HEAD is detached. */
	readonly branch: string | null;
	#heads: ReadonlyMap<string, Rev> | undefined;

	constructor({ root, facts }: Repo) {
		this.root = root;
		this.branch = facts.branch === DETACHED ? null : facts.branch;
	}

	/** The commit of the local branch `name`, or undefined when there is none. */
	of(name: string): Rev | undefined {
		this.#heads ??= this.#readHeads();
		return this.#heads.get(name);
	}

	#readHeads(): ReadonlyMap<string, Rev> {
		const run = readGit(this.root, [
			"for-each-ref",
			"--format=%(objectname) %(refname:lstrip=2)",
			"refs/heads",
		]);
		if (!run.ok)
			throw new Error(`cannot list the branches: ${gitProblem(run)}`);
		const lines = run.stdout.split("\n").filter((line) => line !== "");
		return new Map(
			lines.map((line) => {
				const at = line.indexOf(" ");
				return [line.slice(at + 1), line.slice(0, at)];
			}),
		);
	}

	/** HEAD's commit, or undefined on an unborn branch. */
	head(): Rev | undefined {
		const run = readGit(this.root, [
			"rev-parse",
			"--verify",
			"--quiet",
			"HEAD",
		]);
		return run.ok ? run.stdout.trim() : undefined;
	}
}

type Judged = {
	readonly slice: SliceView;
	readonly abs: AbsPath;
	readonly record: AcceptanceRecord | null;
};

const isText = (value: string | null | undefined): value is string =>
	typeof value === "string" && value !== "";

const buildBranchesOf = ({ slice, record }: Judged): string[] =>
	[slice.build_branch, record?.build_branch].filter(isText);

const unique = <T>(items: readonly T[]): T[] => [...new Set(items)];

/** True when a preflight log of the slice is kept (candidate-workflow.md has implement
    save it once a candidate is built): `<id>-preflight*.log` in the feature's evidence
    folder, or any `*preflight*.log` in the slice's own. */
const hasPreflightLog = ({ slice, abs }: Judged): boolean => {
	const ids = [
		slice.id,
		...contractSections(readFileSync(abs, "utf-8")).map(({ id }) => id),
	].map((id) => `${id.toLowerCase()}-preflight`);
	const logs = (dir: string) =>
		(existsSync(dir) ? readdirSync(dir) : [])
			.map((name) => name.toLowerCase())
			.filter((name) => name.endsWith(".log"));
	return evidenceDirs(abs).some(
		(own) =>
			logs(own).some((name) => name.includes("preflight")) ||
			logs(dirname(dirname(own))).some((name) =>
				ids.some((id) => name.startsWith(id)),
			),
	);
};

const AWAITING: Acceptance = { state: "awaiting", commit: null, reason: null };

/** The acceptance of one slice with no record: awaiting, or none to show. */
const unrecorded = (judged: Judged, tips: Tips): Acceptance | null => {
	const { slice } = judged;
	if (!isApproved(slice.approval) || !isText(slice.build_branch)) return null;
	if (tips.of(slice.build_branch) === undefined) return null;
	return hasPreflightLog(judged) ? AWAITING : null;
};

/** Why the contract `record` was accepted under no longer governs, or null. */
const contractProblem = (
	abs: AbsPath,
	record: AcceptanceRecord,
): string | null => {
	const contract = governingContract(abs);
	if (contract.problem !== undefined) return contract.problem;
	return contract.hash === record.contract_hash
		? null
		: "its contract was approved again after it was accepted";
};

type Place =
	/** In the history of these tips. */
	| { readonly held: readonly Rev[] }
	| { readonly settled: string }
	| { readonly lost: string };

/** Where the accepted commit of `judged` stands (see the header). */
const placeOf = (
	judged: Judged,
	record: AcceptanceRecord,
	family: readonly string[],
	tips: Tips,
): Place => {
	const own = buildBranchesOf(judged);
	const live = family.map((name) => tips.of(name)).filter(isText);
	const gone = `settled: its build branch ${own[0] ?? ""} no longer exists`;
	if (family.length > 0 && live.length === 0) return { settled: gone };
	const held = unique([tips.head(), ...live].filter(isText)).filter((tip) =>
		isAncestor(tips.root, record.commit, tip),
	);
	if (held.length > 0) return { held };
	const alive = own.find((name) => tips.of(name) !== undefined);
	if (alive !== undefined)
		return {
			lost: `its commit is no longer in the history of ${alive} (amended, rebased or reset)`,
		};
	if (own.length > 0) return { settled: gone };
	return tips.branch === null
		? { lost: "its commit is not in the history of HEAD" }
		: { settled: "settled: built on no branch, and HEAD is elsewhere" };
};

/** The acceptances of one feature's slices, read with its git context. */
const featureReader = (feature: FeatureView, home: AbsPath, tips: Tips) => {
	const absOf = (slice: SliceView) => join(home, slice.file);
	const read = feature.slices.map((slice): Judged | { problem: string } => {
		const abs = absOf(slice);
		try {
			return { slice, abs, record: latestAcceptance(abs) };
		} catch (error) {
			return { problem: messageOf(error) };
		}
	});
	const family = unique(
		read.flatMap((r) => ("problem" in r ? [] : buildBranchesOf(r))),
	);
	const fixes = fixReader({
		root: tips.root,
		home,
		feature: feature.slug,
		files: feature.slices.map((s) => s.file),
		accepted: () =>
			unique(
				read.flatMap((r) =>
					"problem" in r ? [] : acceptanceRecords(r.abs).map((a) => a.commit),
				),
			),
	});

	const recorded = (judged: Judged, record: AcceptanceRecord): Acceptance => {
		const { commit } = record;
		const accepted = (reason: string | null): Acceptance => ({
			state: "accepted",
			commit,
			reason,
		});
		const voided = (reason: string): Acceptance => ({
			state: "void",
			commit,
			reason,
		});
		const problem = contractProblem(judged.abs, record);
		if (problem !== null) return voided(problem);
		const place = placeOf(judged, record, family, tips);
		if ("lost" in place) return voided(place.lost);
		if ("settled" in place) return accepted(place.settled);
		const reached = place.held
			.map((tip) => fixes.reaches(judged.slice.file, commit, tip))
			.find((why) => why !== null);
		return reached ? voided(reached) : accepted(null);
	};

	return (index: number): Acceptance | null => {
		const judged = read[index];
		if (judged === undefined) return null;
		if ("problem" in judged) return brokenBy(judged.problem);
		try {
			return judged.record === null
				? unrecorded(judged, tips)
				: recorded(judged, judged.record);
		} catch (error) {
			return brokenBy(messageOf(error));
		}
	};
};

const brokenBy = (reason: string): Acceptance => ({
	state: "broken",
	commit: null,
	reason,
});

/** What cannot be told about the acceptances of `slices`, for status's reconcile; an
    approval already reported as such is not told twice. */
const brokenOf = (slices: readonly SliceView[]): Broken[] =>
	slices.flatMap(({ file, approval, acceptance }) => {
		const told = ["unknown", "broken"].includes(approvalState(approval));
		return acceptance?.state === "broken" && !told
			? [{ target: file, reason: `its acceptance: ${acceptance.reason}` }]
			: [];
	});

/** `artifacts` (read under `home`) with the acceptance of each slice that has one, as
    the worktree `repo` sees it, the broken ones added to its broken parts. */
export const withAcceptances = (
	artifacts: Artifacts,
	repo: Repo,
	home: AbsPath,
): Artifacts => {
	if ("status" in artifacts.features) return artifacts;
	const tips = new Tips(repo);
	const features = artifacts.features.map((feature) => {
		const acceptanceAt = featureReader(feature, home, tips);
		const slices = feature.slices.map((slice, i): SliceView => {
			const acceptance = acceptanceAt(i);
			return acceptance === null ? slice : { ...slice, acceptance };
		});
		return { ...feature, slices };
	});
	const broken = features.flatMap((feature) => brokenOf(feature.slices));
	return { ...artifacts, features, broken: [...artifacts.broken, ...broken] };
};
