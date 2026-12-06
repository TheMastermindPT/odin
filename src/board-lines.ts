// board-lines.ts — the plain lines of `odin board` (`data.lines`, and `data.text` with
// `--text`), card style like `odin status`: one line per map item, worktree, drift note
// and the snapshot, built only from the board's own data. A worktree is named by its
// row's `name`, never its path (a path can name the user's home folder).

import type { Drift } from "./board-drift.ts";
import type { BoardView } from "./board-html.ts";
import {
	type BoardRow,
	type FeaturesBoard,
	type ListBoard,
	type MapBoard,
	nameIn,
} from "./board-read.ts";
import type { Snapshot } from "./board-snapshot.ts";
import type { MapItem } from "./map-file.ts";

const docStatus = (status: unknown): string =>
	typeof status === "string" ? status : "unavailable";

const itemLine = (item: MapItem): string =>
	[
		`${item.status} ${item.id}: ${item.title} · ${item.kind}`,
		item.depends_on.length > 0 ? ` · after ${item.depends_on.join(", ")}` : "",
		item.ref === undefined ? "" : ` · ref ${item.ref}`,
		item.issue === undefined ? "" : ` · #${item.issue}`,
		item.owner ? ` · owner ${item.owner}` : "",
	].join("");

const rowLine = (row: BoardRow): string => {
	const at = `${row.branch ?? "(no branch)"} @ ${row.head ?? "no commit"}`;
	const last = row.commits?.[0];
	const tail =
		row.state === "ok"
			? ` · feature ${row.feature ?? "none"} · next ${row.next?.action ?? "unknown"}`
			: "";
	return `worktree ${row.name}: ${at} · ${row.state}${tail}${last ? ` · last: ${last.subject}` : ""}`;
};

const driftLine = (d: Drift, rows: readonly BoardRow[]): string =>
	"ref" in d
		? `drift: ${d.item} is ${d.status} but ${d.ref} approval is ${d.approval}`
		: `drift: ${d.item} is ${d.status} but ${nameIn(rows, d.worktree)} owns feature ${d.feature}`;

const snapshotLine = (snapshot: Snapshot | null, effort: string): string[] => {
	if (snapshot === null) return [];
	if (snapshot.status === "present")
		return [`snapshot from ${snapshot.fetched_at}`];
	if (snapshot.status === "missing")
		return [`snapshot missing: run odin map sync ${effort}`];
	return [`snapshot broken: ${snapshot.path}: ${snapshot.reason}`];
};

const mapLines = (board: MapBoard): string[] => [
	`map ${board.map.effort}: ${board.map.title} (updated ${board.map.updated}) · ${board.items.length} items`,
	...board.items.map(itemLine),
	...board.worktrees.map(rowLine),
	...board.drift.map((d) => driftLine(d, board.worktrees)),
	...snapshotLine(board.snapshot, board.map.effort),
];

const featuresLines = (board: FeaturesBoard): string[] => {
	const features = "status" in board.features ? [] : board.features;
	return [
		"status" in board.features
			? `features: unavailable (${board.features.reason})`
			: `features: ${features.length} (no effort map under docs/maps/)`,
		...features.flatMap((f) => [
			`feature ${f.slug}: ${docStatus(f.status)} · branch ${f.branch ?? "none"} · ${f.slices.length} slice(s)`,
			...f.slices.map(
				(s) =>
					`  slice ${s.id}: ${docStatus(s.status)} · approval ${s.approval}`,
			),
		]),
		...board.worktrees.map(rowLine),
	];
};

const listLines = (board: ListBoard): string[] => [
	`maps: ${board.maps.length}; pick one with --map <effort>`,
	...board.maps.map(
		(m) => `map ${m.effort}: ${m.title ?? "(unreadable)"} · ${m.state}`,
	),
	...board.worktrees.map(rowLine),
];

/** The plain lines of `view`, by its mode. */
export const linesOf = (view: BoardView): string[] => {
	switch (view.mode) {
		case "map":
			return mapLines(view.board);
		case "features":
			return featuresLines(view.board);
		case "map-list":
			return listLines(view.board);
	}
};
