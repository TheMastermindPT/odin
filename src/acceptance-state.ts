// acceptance-state.ts: what `odin status` says about the human acceptance of each slice,
// from its records (skills/_shared/acceptance.mjs) and git, read-only:
//   accepted  the latest record holds: it names the contract that governs now, its commit
//             is in the history of the slice's build branch, and no deep-review fix commit
//             that reaches the slice (acceptance-fixes.ts) came after it. Also a settled
//             slice: its build branch is gone and neither another build branch of the
//             feature nor HEAD holds its commit, so a squash merge never takes an acceptance back;
//   void      the contract changed or was approved again, the build branch lives on
//             without the commit (amended, rebased, reset), or such a fix commit came
//             after it;
//   broken    a record, the approval or the history cannot be read: never another state;
//   awaiting  no record, the contract is approved, the slice's `build_branch` still exists
//             and a preflight log shows a built candidate.
// Any other slice has no acceptance state: one not built yet, or one finished before
// acceptances were recorded.
//
// The build branch of a slice is its `build_branch:`, else the one its record kept, each
// followed when it was renamed (acceptance-history.ts). While it lives it alone decides
// whether the commit is still there; once it is gone, another build branch of the feature
// may hold it. A fix may land on a later slice's branch, so fix commits are read on every
// build branch of the feature that holds the commit. Only when none does is HEAD looked at
// (a fast-forward merge with the branch deleted): other work lands there too, so only the
// fix commits known to be this feature's count (acceptance-fixes.ts).

import { join } from "node:path";
import {
	type AcceptanceRecord,
	acceptancesOf,
	governingContract,
	hasPreflightLog,
} from "../skills/_shared/acceptance.mjs";
import { fixReader, type Held } from "./acceptance-fixes.ts";
import { History, once } from "./acceptance-history.ts";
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
import type { Repo } from "./status-git.ts";
import type { Home } from "./status-home.ts";

/** How the reason of an accepted slice that no branch holds any more begins. */
const SETTLED = "settled: ";

/** True for a slice accepted at a commit that neither a build branch nor HEAD holds. */
export const isSettled = (acceptance: Acceptance | undefined): boolean =>
	acceptance?.state === "accepted" &&
	acceptance.reason?.startsWith(SETTLED) === true;

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

type Judged = {
	readonly slice: SliceView;
	readonly abs: AbsPath;
	readonly record: AcceptanceRecord | null;
	/** Every commit it was accepted at. */
	readonly commits: readonly Rev[];
};

const isText = (value: string | null | undefined): value is string =>
	typeof value === "string" && value !== "";

/** The names a slice gives its build branch: its frontmatter first, then its record. */
const namesOf = ({ slice, record }: Judged): string[] =>
	[slice.build_branch, record?.build_branch].filter(isText);

const unique = <T>(items: readonly T[]): T[] => [...new Set(items)];

const AWAITING: Acceptance = { state: "awaiting", commit: null, reason: null };

/** The acceptance of one slice with no record: awaiting, or none to show. */
const unrecorded = (judged: Judged, history: History): Acceptance | null => {
	const { slice } = judged;
	if (!isApproved(slice.approval) || !isText(slice.build_branch)) return null;
	if (history.liveOf([slice.build_branch]) === undefined) return null;
	return hasPreflightLog(judged.abs) ? AWAITING : null;
};

/** Why the contract `record` was accepted under no longer governs, or null. */
const contractProblem = (
	abs: AbsPath,
	record: AcceptanceRecord,
): string | null => {
	const contract = governingContract(abs);
	if (contract.problem !== undefined) return contract.problem;
	// The same hash can be approved again: it leaves the frontmatter out.
	const isSame =
		contract.hash === record.contract_hash &&
		(contract.at ?? 0) <= Date.parse(record.recorded_at);
	return isSame
		? null
		: "its contract was approved again after it was accepted";
};

type Place =
	/** In the history of the tips whose fix commits are read. */
	Held | { readonly settled: string } | { readonly lost: string };

/** Where a commit that no build branch of the feature holds stands. `names` are its
    slice's, all gone; `isNamed` is false when the whole feature names none. */
const unheldPlace = (
	commit: Rev,
	names: readonly string[],
	isNamed: boolean,
	history: History,
): Place => {
	const head = history.head();
	if (head !== undefined && history.holds(head, commit))
		return { tips: [head], on: "head" };
	const [name] = names;
	if (name !== undefined)
		return { settled: `${SETTLED}its build branch ${name} no longer exists` };
	return history.branch === null && !isNamed
		? { lost: "its commit is not in the history of HEAD" }
		: { settled: `${SETTLED}built on no branch, and HEAD is elsewhere` };
};

/** Where the accepted commit of `judged` stands (see the header). `family` holds the tips
    of the feature's live build branches. */
const placeOf = (
	judged: Judged,
	commit: Rev,
	family: readonly Rev[],
	history: History,
): Place => {
	const names = namesOf(judged);
	const own = history.liveOf(names, commit);
	const tip = own === undefined ? undefined : history.tipOf(own);
	if (tip !== undefined && !history.holds(tip, commit))
		return {
			lost: `its commit is no longer in the history of ${own} (amended, rebased or reset)`,
		};
	const held = family.filter((other) => history.holds(other, commit));
	return held.length > 0
		? { tips: held, on: "build" }
		: unheldPlace(commit, names, family.length > 0, history);
};

/** The slice `slice` of `home` with its records, read once, or why they are broken. */
const judgedOf = (
	slice: SliceView,
	home: AbsPath,
): Judged | { readonly problem: string } => {
	const abs = join(home, slice.file);
	try {
		const { latest, all } = acceptancesOf(abs);
		return { slice, abs, record: latest, commits: all.map((r) => r.commit) };
	} catch (error) {
		return { problem: messageOf(error) };
	}
};

/** The acceptances of one feature's slices, read with its git history. */
const featureReader = (
	feature: FeatureView,
	{ root: home, reports }: Home,
	history: History,
) => {
	const read = feature.slices.map((slice) => judgedOf(slice, home));
	const judgedSlices = read.flatMap((r) => ("problem" in r ? [] : [r]));
	const branches = once(() =>
		unique(
			judgedSlices
				.flatMap((judged) => [
					...namesOf(judged),
					history.liveOf(namesOf(judged), judged.record?.commit),
				])
				.filter(isText),
		),
	);
	const family = once(() =>
		unique(
			branches()
				.map((name) => history.tipOf(name))
				.filter(isText),
		),
	);
	const fixesOn = fixReader({
		history,
		home,
		reports,
		feature: feature.slug,
		files: feature.slices.map((s) => s.file),
		branches: () =>
			branches().length > 0 ? branches() : [feature.branch].filter(isText),
	});

	const recorded = (judged: Judged, record: AcceptanceRecord): Acceptance => {
		const { commit, unproven } = record;
		const gap = unproven === undefined ? {} : { unproven };
		const accepted = (reason: string | null): Acceptance => ({
			state: "accepted",
			commit,
			reason,
			...gap,
		});
		const voided = (reason: string) =>
			({ state: "void", commit, reason }) as const;
		const problem = contractProblem(judged.abs, record);
		if (problem !== null) return voided(problem);
		const place = placeOf(judged, commit, family(), history);
		if ("lost" in place) return voided(place.lost);
		if ("settled" in place) return accepted(place.settled);
		const { reached, note } = fixesOn(judged.slice.file, commit, place);
		return reached === undefined
			? accepted(note ?? null)
			: { ...voided(reached.why), fix_commit: reached.by, ...gap };
	};

	return (index: number): Acceptance | null => {
		const judged = read[index];
		if (judged === undefined) return null;
		if ("problem" in judged) return brokenBy(judged.problem);
		try {
			return judged.record === null
				? unrecorded(judged, history)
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
	home: Home,
): Artifacts => {
	if ("status" in artifacts.features) return artifacts;
	const history = new History(repo);
	const features = artifacts.features.map((feature) => {
		const acceptanceAt = featureReader(feature, home, history);
		const slices = feature.slices.map((slice, i): SliceView => {
			const acceptance = acceptanceAt(i);
			return acceptance === null ? slice : { ...slice, acceptance };
		});
		return { ...feature, slices };
	});
	const broken = features.flatMap((feature) => brokenOf(feature.slices));
	return { ...artifacts, features, broken: [...artifacts.broken, ...broken] };
};
