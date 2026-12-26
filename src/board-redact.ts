// board-redact.ts — the one path redaction of `odin board` (W3c S4c): a git- or
// file-derived reason string (a worktree's `state`, its `next` reason and target, `waiting_on`,
// `behind_base` and `rebase` reasons, a plan's status, approval, acceptance and proofs, the features reason, the snapshot reason, the
// board's diagnostics) can hold an absolute path. Before anything is rendered the board
// goes through `redactView`, so the HTML page and `--text` show the same redacted
// reasons: the repository root becomes `.`, the home folder `~`. `odin cross` redacts
// the agy error text it shows with the same `pathRedactor` (cross-drivers.ts, its
// worktree as the root). Each path is matched
// in every spelling an error message uses (`/` or `\`; any case on Windows), the longer
// first, and only as a whole name (`<home>x` stays as it is). Paths kept for local use
// (a row's `path`, a drift's `worktree`) are left alone: they are never rendered.

import type { BoardView } from "./board-html.ts";
import type { Plans } from "./board-plans.ts";
import type { BoardRow } from "./board-read.ts";
import type { Snapshot } from "./board-snapshot.ts";
import type {
	Acceptance,
	Approval,
	DocStatus,
	FeatureView,
	SliceView,
} from "./status-artifacts.ts";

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

const docOf = <T extends { readonly status: DocStatus }>(
	doc: T,
	redact: Redact,
): T => {
	const { status } = doc;
	if (typeof status === "string") return doc;
	return { ...doc, status: { ...status, reason: redact(status.reason) } };
};

/** A plan with its status, approval and contract faults redacted; a flat brief may have no
    approval. */
const fileOf = <
	T extends {
		readonly status: DocStatus;
		readonly approval?: Approval;
		readonly contract_faults?: readonly string[];
	},
>(
	file: T,
	redact: Redact,
): T => {
	const doc = docOf(file, redact);
	const faults = file.contract_faults;
	return {
		...doc,
		...(file.approval === undefined ? {} : { approval: redact(file.approval) }),
		...(faults === undefined ? {} : { contract_faults: faults.map(redact) }),
	};
};

const acceptanceOf = (one: Acceptance, redact: Redact): Acceptance => {
	if (one.state === "awaiting") return one;
	if (one.state === "accepted")
		return { ...one, reason: one.reason && redact(one.reason) };
	return { ...one, reason: redact(one.reason) };
};

const sliceOf = (slice: SliceView, redact: Redact): SliceView => {
	const { acceptance } = slice;
	const shown = fileOf(slice, redact);
	return acceptance === undefined
		? shown
		: { ...shown, acceptance: acceptanceOf(acceptance, redact) };
};

const featureOf = (feature: FeatureView, redact: Redact): FeatureView => ({
	...docOf(feature, redact),
	intent: feature.intent && fileOf(feature.intent, redact),
	slices: feature.slices.map((s) => sliceOf(s, redact)),
});

const plansOf = (plans: Plans, redact: Redact): Plans => ({
	features: plans.features.map((f) => featureOf(f, redact)),
	briefs: plans.briefs.map((b) => fileOf(b, redact)),
	gates: plans.gates.map((g) => ({ ...g, reason: redact(g.reason) })),
	unread: plans.unread.map(redact),
});

/** `view` with every reason it renders redacted. */
export const redactView = (view: BoardView, redact: Redact): BoardView => {
	const worktrees = view.board.worktrees.map((r) => rowOf(r, redact));
	const plans = plansOf(view.plans, redact);
	switch (view.mode) {
		case "map":
			return {
				mode: "map",
				plans,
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
				plans,
				board: {
					...view.board,
					worktrees,
					features:
						"status" in features
							? { ...features, reason: redact(features.reason) }
							: features.map((f) => featureOf(f, redact)),
				},
			};
		}
		case "map-list":
			return { mode: "map-list", plans, board: { ...view.board, worktrees } };
	}
};
