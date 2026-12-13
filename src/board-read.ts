// board-read.ts — what `odin board` shows (W3c S4a M3), composed deterministically from
// three sources and nothing else:
//   status   `odin status --all`'s rows (status-fleet.ts fleetOf, in-process, never a
//            spawn) and plain status's features of this worktree (status-read.ts);
//   map      the selected effort map's items (map-read.ts), as written;
//   git log  each worktree's own commits, `git --no-optional-locks log -n 5
//            --format=%H%x09%s <base>..HEAD` with the base ref `--all` resolved for
//            the row (status-base.ts, `behind_base.ref`): null for a row that cannot be
//            read (bare, prunable, unreadable), [] for an unborn branch, null with a
//            diagnostic when there is no base ref or git refuses (never main's commits).
// Then the drift notes (board-drift.ts) and the offline snapshot (board-snapshot.ts).
// Every view also carries `--all`'s fleet checks as computed (`fleet`: overlaps and
// brief drift), so the HTML page (board-html.ts) shows them from the board alone.
// Three views: a map, the features (no map), or the list of maps (several, none
// picked). It writes nothing.

import { DETACHED } from "../skills/_shared/cycles.mjs";
import { type Drift, driftOf } from "./board-drift.ts";
import { readSnapshot, type Snapshot } from "./board-snapshot.ts";
import { gitProblem, runGit } from "./git.ts";
import type { MapItem } from "./map-file.ts";
import { type MapRead, type Roots, readMap } from "./map-read.ts";
import type { CurrentBy, Features } from "./status-card.ts";
import type { FleetData, FleetRow, fleetOf } from "./status-fleet.ts";
import type { StatusRead } from "./status-read.ts";

type Commit = { readonly sha: string; readonly subject: string };

/** A row with its commits and `name`: what the shareable page and `--text` call the
    worktree, its branch, else (detached, no branch) its folder's name. `path` is kept
    for local use, but the shareable outputs never print it (it can name a home folder). */
export type BoardRow = FleetRow & {
	readonly name: string;
	readonly commits: readonly Commit[] | null;
	/** Why its feature is current (`branch`: its intent or a slice names it), null for a
	    row that cannot be read or has no current feature. */
	readonly current_by: CurrentBy | null;
	/** The latest stage the cycle log records on its branch, else null. */
	readonly last_stage: string | null;
};

/** The worktree's shareable name: `branch`, else the last segment of `path`. */
const nameOf = (path: string, branch: string | null): string =>
	branch === null || branch === DETACHED
		? (path.replaceAll("\\", "/").split("/").filter(Boolean).at(-1) ?? "")
		: branch;

/** The name of the worktree at `path` among `rows`; its folder's name when not there. */
export const nameIn = (rows: readonly BoardRow[], path: string): string =>
	rows.find((r) => r.path === path)?.name ?? nameOf(path, null);

/** `odin status --all`'s fleet checks, as computed: write-set overlaps, brief drift. */
export type Fleet = FleetData["fleet"];

export type MapBoard = {
	readonly map: {
		readonly effort: string;
		readonly title: string;
		readonly updated: string;
	};
	readonly items: readonly MapItem[];
	readonly worktrees: readonly BoardRow[];
	readonly drift: readonly Drift[];
	readonly snapshot: Snapshot | null;
	readonly fleet: Fleet;
};

export type FeaturesBoard = {
	readonly features: Features;
	readonly worktrees: readonly BoardRow[];
	readonly fleet: Fleet;
};

export type ListBoard = {
	readonly maps: readonly {
		readonly effort: string;
		readonly path: string;
		readonly title: string | null;
		readonly state: "acceptable" | "uncertain" | "broken";
	}[];
	readonly worktrees: readonly BoardRow[];
	readonly fleet: Fleet;
};

/** What the board reads once: the fleet, this worktree's status and the roots. */
export type BoardInput = {
	readonly fleet: ReturnType<typeof fleetOf>;
	readonly self: StatusRead;
	readonly roots: Roots;
};

const LOG = ["--no-optional-locks", "log", "-n", "5", "--format=%H%x09%s"];

const commitOf = (line: string): Commit => {
	const tab = line.indexOf("\t");
	return { sha: line.slice(0, tab), subject: line.slice(tab + 1) };
};

/** The row's own last five commits, `<base>..HEAD` with the base ref status-base.ts
    resolved for it (`behind_base`); null with a diagnostic when it has none. */
const commitsOf = (row: FleetRow, diagnostics: string[]): Commit[] | null => {
	if (row.state !== "ok") return null;
	if (row.head === null) return [];
	const base = row.behind_base?.ref ?? null;
	if (base === null) {
		diagnostics.push(`${row.path}: commits unknown: no base ref`);
		return null;
	}
	const run = runGit(row.path, [...LOG, `${base}..HEAD`, "--"]);
	if (!run.ok) {
		diagnostics.push(`${row.path}: git log unreadable: ${gitProblem(run)}`);
		return null;
	}
	return run.stdout
		.split("\n")
		.filter((line) => line.includes("\t"))
		.map(commitOf);
};

const stageOf = (status: StatusRead): string | null => {
	const { activity } = status.parts;
	return activity.status === "ok" ? activity.stage : null;
};

/** Every `--all` row with its own last five commits, in the fleet's order. */
export const rowsOf = (input: BoardInput, diagnostics: string[]): BoardRow[] =>
	input.fleet.reads.map(({ row, status }) => {
		const read = row.state === "ok" ? status : null;
		return {
			...row,
			name: nameOf(row.path, row.branch),
			commits: commitsOf(row, diagnostics),
			current_by: read?.picked.currentBy ?? null,
			last_stage: read === null ? null : stageOf(read),
		};
	});

export const mapBoard = (
	input: BoardInput,
	read: MapRead & { readonly map: NonNullable<MapRead["map"]> },
	rows: readonly BoardRow[],
	diagnostics: string[],
): MapBoard => {
	const { effort, title, updated, items } = read.map;
	const hasCommits = (path: string) =>
		(rows.find((r) => r.path === path)?.commits?.length ?? 0) > 0;
	return {
		map: { effort, title, updated },
		items,
		worktrees: rows,
		drift: driftOf(
			items,
			input.self.parts.features,
			input.fleet.reads,
			hasCommits,
		),
		snapshot: readSnapshot(input.roots.home, effort, items, diagnostics),
		fleet: input.fleet.data.fleet,
	};
};

export const featuresBoard = (
	input: BoardInput,
	rows: readonly BoardRow[],
): FeaturesBoard => ({
	features: input.self.parts.features,
	worktrees: rows,
	fleet: input.fleet.data.fleet,
});

const stateOf = (read: MapRead) => {
	if (read.problems.length > 0) return "broken" as const;
	return read.notes.length > 0
		? ("uncertain" as const)
		: ("acceptable" as const);
};

export const listBoard = (
	input: BoardInput,
	efforts: readonly string[],
	rows: readonly BoardRow[],
	diagnostics: string[],
): ListBoard => ({
	maps: efforts.map((effort) => {
		const read = readMap(input.roots, effort);
		diagnostics.push(...read.problems);
		return {
			effort,
			path: read.path,
			title: read.map?.title ?? null,
			state: stateOf(read),
		};
	}),
	worktrees: rows,
	fleet: input.fleet.data.fleet,
});
