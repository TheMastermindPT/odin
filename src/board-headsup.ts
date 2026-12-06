// board-headsup.ts — the Heads-up group of `odin board`'s page (copy spec section 5),
// rendered only when there is a hazard: two worktrees planning to edit one file, a
// rebase that would conflict, a plan that differs between checkouts, a checkout that is
// missing or cannot be read, an unreadable GitHub snapshot or unreadable feature plans.

import {
	drawer,
	type Html,
	h,
	itemRow,
	joined,
	label,
	mono,
	NOTHING,
	pair,
	plural,
	RING,
	section,
	span,
	strong,
} from "./board-html-parts.ts";
import { type BoardRow, type Fleet, nameIn } from "./board-read.ts";
import type { BoardView } from "./board-view.ts";

type Note = { readonly tone: "err" | "warn"; readonly html: Html };

const note = (
	tone: Note["tone"],
	right: string,
	sentence: Html,
	pairs: readonly Html[],
): Note => ({
	tone,
	html: itemRow(
		tone === "err" ? RING.blocked : RING.doing,
		sentence,
		label(tone, right),
		drawer(pairs),
	),
});

const overlapNotes = (fleet: Fleet, rows: readonly BoardRow[]): Note[] =>
	fleet.overlaps.map((o) => {
		const [a, b] = o.worktrees.map((p) => nameIn(rows, p));
		const [path] = o.paths;
		const what =
			o.paths.length === 1 && path !== undefined
				? mono(path)
				: h`<span>${o.paths.length}</span> shared files`;
		return note(
			"err",
			"File overlap",
			h`${strong(a ?? "")} and ${strong(b ?? "")} both plan to edit ${what}.`,
			[
				pair("checkouts", h`${span(a ?? "")}, ${span(b ?? "")}`),
				pair("slices", joined(o.slices.map(mono))),
				pair("files", joined(o.paths.map(mono))),
			],
		);
	});

const rebaseNotes = (rows: readonly BoardRow[]): Note[] =>
	rows.flatMap((row) => {
		const { rebase } = row;
		if (row.state !== "ok" || rebase?.status !== "blocked") return [];
		const ref = row.behind_base?.ref ?? "main";
		const [file] = rebase.files;
		const where =
			rebase.files.length === 1 && file !== undefined
				? mono(file)
				: plural(rebase.files.length, "file");
		return [
			note(
				"err",
				"Conflict",
				h`${strong(row.name)} conflicts with newer changes on ${span(ref)} in ${where}.`,
				[
					pair("checkout", mono(row.name)),
					pair("base", mono(ref)),
					pair("conflicting files", joined(rebase.files.map(mono))),
				],
			),
		];
	});

const driftNotes = (fleet: Fleet, rows: readonly BoardRow[]): Note[] =>
	fleet.drift.map((d) =>
		note(
			"warn",
			"Plan mismatch",
			h`The plan for ${strong(d.feature)} differs across ${plural(d.worktrees.length, "checkout")}.`,
			[
				pair("feature", mono(d.feature)),
				pair(
					"checkouts",
					joined(d.worktrees.map((p) => span(nameIn(rows, p)))),
				),
			],
		),
	);

const checkoutNotes = (rows: readonly BoardRow[]): Note[] =>
	rows.flatMap((row) => {
		if (row.state === "ok" || row.state === "unknown (bare)") return [];
		const pairs = [
			pair("checkout", mono(row.name)),
			pair("state", span(row.state)),
		];
		return [
			row.state === "unknown (prunable)"
				? note(
						"warn",
						"Missing folder",
						h`Checkout ${strong(row.name)} is missing on disk and can be cleaned up.`,
						pairs,
					)
				: note(
						"err",
						"Unreadable",
						h`Checkout ${strong(row.name)} could not be read.`,
						pairs,
					),
		];
	});

const viewNotes = (view: BoardView): Note[] => {
	if (view.mode === "map") {
		const { snapshot } = view.board;
		if (snapshot?.status !== "broken") return [];
		return [
			note(
				"err",
				"Sync error",
				h`The saved GitHub sync file could not be read.`,
				[
					pair("file", mono(snapshot.path)),
					pair("reason", span(snapshot.reason)),
				],
			),
		];
	}
	if (view.mode !== "features" || !("status" in view.board.features)) return [];
	return [
		note("err", "Unreadable", h`Feature plans could not be read.`, [
			pair("reason", span(view.board.features.reason)),
		]),
	];
};

/** The Heads-up section, or nothing when there is no hazard. */
export const headsUpSection = (view: BoardView): Html => {
	const { worktrees: rows, fleet } = view.board;
	const notes = [
		...overlapNotes(fleet, rows),
		...rebaseNotes(rows),
		...driftNotes(fleet, rows),
		...checkoutNotes(rows),
		...viewNotes(view),
	];
	if (notes.length === 0) return NOTHING;
	const tone = notes.some((n) => n.tone === "err") ? "is-err" : "is-action";
	return section(
		"Heads-up",
		plural(notes.length, "note"),
		h`<div class="headsup-rail">${notes.map((n) => n.html)}</div>`,
		tone,
	);
};
