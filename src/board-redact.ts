// board-redact.ts — the one path redaction of `odin board` (W3c S4c): a git- or
// file-derived reason string (a worktree's `state`, its `next` reason and target, `waiting_on`,
// `behind_base` and `rebase` reasons, the features reason, the snapshot reason, the
// board's diagnostics) can hold an absolute path. Before anything is rendered the board
// goes through `redactView`, so the HTML page and `--text` show the same redacted
// reasons: the repository root becomes `.`, the home folder `~`. `odin cross` redacts
// the agy error text it shows with the same `pathRedactor` (cross-drivers.ts, its
// worktree as the root). Each path is matched
// in every spelling an error message uses (`/` or `\`; any case on Windows), the longer
// first, and only as a whole name (`<home>x` stays as it is). Paths kept for local use
// (a row's `path`, a drift's `worktree`) are left alone: they are never rendered.

import type { BoardView } from "./board-html.ts";
import type { BoardRow } from "./board-read.ts";
import type { Snapshot } from "./board-snapshot.ts";

export type Redact = (text: string) => string;

/** The folders to hide: the repository root (`.`) and the home folder (`~`). */
export type RedactRoots = { readonly root: string; readonly home: string };

const escapeRe = (text: string): string =>
	text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const spellings = (path: string): string[] => [
	...new Set([path, path.replaceAll("\\", "/"), path.replaceAll("/", "\\")]),
];

const WINDOWS = process.platform === "win32";
const keyOf = (path: string): string =>
	(WINDOWS ? path.toLowerCase() : path).replaceAll("\\", "/");

/** The redaction of `roots`: each whole-name occurrence of either folder replaced. */
export const pathRedactor = ({ root, home }: RedactRoots): Redact => {
	const targets = new Map<string, string>();
	for (const [path, to] of [
		[root, "."],
		[home, "~"],
	] as const) {
		const trimmed = path.replace(/[\\/]+$/, "");
		if (trimmed.length > 1 && !targets.has(keyOf(trimmed)))
			targets.set(keyOf(trimmed), to);
	}
	const variants = [...targets.keys()]
		.flatMap(spellings)
		.sort((a, b) => b.length - a.length);
	if (variants.length === 0) return (text) => text;
	const pattern = new RegExp(
		`(?:${variants.map(escapeRe).join("|")})(?![\\w.-])`,
		WINDOWS ? "gi" : "g",
	);
	return (text) =>
		text.replace(pattern, (match) => targets.get(keyOf(match)) ?? match);
};

/** A next step with its reason and its target (a path) redacted. */
const nextOf = (next: BoardRow["next"], redact: Redact): BoardRow["next"] =>
	next === null
		? null
		: {
				...next,
				reason: redact(next.reason),
				target: next.target === null ? null : redact(next.target),
			};

const rowOf = (row: BoardRow, redact: Redact): BoardRow => {
	const { waiting_on: waiting, behind_base: behind, rebase } = row;
	return {
		...row,
		state: redact(row.state),
		next: nextOf(row.next, redact),
		waiting_on:
			waiting === null || waiting.who === "human"
				? waiting
				: { ...waiting, reason: redact(waiting.reason) },
		behind_base:
			behind?.status === "unknown"
				? { ...behind, reason: redact(behind.reason) }
				: behind,
		rebase:
			rebase?.status === "unknown"
				? { ...rebase, reason: redact(rebase.reason) }
				: rebase,
	};
};

const snapshotOf = (snapshot: Snapshot | null, redact: Redact) =>
	snapshot?.status === "broken"
		? { ...snapshot, reason: redact(snapshot.reason) }
		: snapshot;

/** `view` with every reason it renders redacted. */
export const redactView = (view: BoardView, redact: Redact): BoardView => {
	const worktrees = view.board.worktrees.map((r) => rowOf(r, redact));
	switch (view.mode) {
		case "map":
			return {
				mode: "map",
				board: {
					...view.board,
					worktrees,
					snapshot: snapshotOf(view.board.snapshot, redact),
				},
			};
		case "features": {
			const { features } = view.board;
			return {
				mode: "features",
				board: {
					...view.board,
					worktrees,
					features:
						"status" in features
							? { ...features, reason: redact(features.reason) }
							: features,
				},
			};
		}
		case "map-list":
			return { mode: "map-list", board: { ...view.board, worktrees } };
	}
};
