// board-drift.ts — where an effort map and the work disagree (W3c S4a M3). Computed for
// `odin board`, never written back: the map's statuses are set by hand and stay as set.
//   approval  an item whose `ref` is a feature's `intent.md` or slice file and whose map
//             status is doing, review or done while that file's approval (odin status,
//             status-artifacts.ts) is none or reopens:
//             { item, status, ref, approval };
//   worktree  an item still `todo` whose `ref` lies in a feature that an active worktree
//             branch owns (the worktree's current feature is picked by its branch,
//             `current_by: "branch"`, and it has commits or a pending handoff):
//             { item, status, worktree, branch, feature }.
// Every value comes from the map, the status JSON or the git log, in map order.

import { posix } from "node:path";
import type { MapItem } from "./map-file.ts";
import { approvalState, type FileView } from "./status-artifacts.ts";
import type { Features } from "./status-card.ts";
import type { FleetRead } from "./status-fleet.ts";

export type Drift =
	| {
			readonly item: string;
			readonly status: string;
			readonly ref: string;
			readonly approval: string;
	  }
	| {
			readonly item: string;
			readonly status: string;
			readonly worktree: string;
			readonly branch: string | null;
			readonly feature: string;
	  };

const STARTED = new Set(["doing", "review", "done"]);
const UNAPPROVED = new Set(["none", "reopens"]);
const FEATURE_REF = /^\.odin\/artifacts\/features\/([^/]+)\//;

const filesOf = (features: Features): FileView[] =>
	"status" in features
		? []
		: features.flatMap((f) => [...(f.intent ? [f.intent] : []), ...f.slices]);

const approvalDrift = (
	items: readonly MapItem[],
	features: Features,
): Drift[] => {
	const byFile = new Map(filesOf(features).map((f) => [f.file, f]));
	return items.flatMap(({ id, status, ref }): Drift[] => {
		if (ref === undefined || !STARTED.has(status)) return [];
		const file = byFile.get(posix.normalize(ref));
		return file && UNAPPROVED.has(approvalState(file.approval))
			? [{ item: id, status, ref, approval: file.approval }]
			: [];
	});
};

/** A worktree that owns its feature by branch and is at work on it. */
type Owner = {
	readonly worktree: string;
	readonly branch: string | null;
	readonly feature: string;
};

/** The worktree's current feature when its branch picked it, else null. */
const byBranch = (status: FleetRead["status"]) =>
	status?.picked.currentBy === "branch" ? status.picked.current : null;

/** The active branch owners among `reads`; `hasCommits` says whether a row has any. */
const ownersOf = (
	reads: readonly FleetRead[],
	hasCommits: (path: string) => boolean,
): Owner[] =>
	reads.flatMap(({ row, status }): Owner[] => {
		const feature = byBranch(status);
		if (status === null || feature === null) return [];
		const active =
			hasCommits(row.path) || status.parts.handoff.status === "pending";
		return active
			? [{ worktree: row.path, branch: row.branch, feature: feature.slug }]
			: [];
	});

const ownerDrift = (
	items: readonly MapItem[],
	owners: readonly Owner[],
): Drift[] =>
	items.flatMap(({ id, status, ref }): Drift[] => {
		const slug =
			ref === undefined
				? undefined
				: FEATURE_REF.exec(posix.normalize(ref))?.[1];
		if (status !== "todo" || slug === undefined) return [];
		return owners
			.filter((o) => o.feature === slug)
			.map((o) => ({ item: id, status, ...o }));
	});

/** The drift notes of `items` against the features and the worktrees. */
export const driftOf = (
	items: readonly MapItem[],
	features: Features,
	reads: readonly FleetRead[],
	hasCommits: (path: string) => boolean,
): Drift[] => {
	const owners = ownersOf(reads, hasCommits);
	const byItem = (d: Drift) => items.findIndex((i) => i.id === d.item);
	return [...approvalDrift(items, features), ...ownerDrift(items, owners)].sort(
		(a, b) => byItem(a) - byItem(b),
	);
};
