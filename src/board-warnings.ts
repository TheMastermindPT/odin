// board-warnings.ts — every problem the board found, for the last part of `odin board`'s
// page: two worktrees planning to edit one file, newer changes on the base to files with
// local edits, a plan that differs between worktrees, a worktree, a question, a plan, an
// approval or an acceptance that cannot be read, a broken GitHub snapshot, a broken map,
// and a step marked finished before one it depends on. Each names the pieces of work it
// touches, with plain words for their cards; one that no card tells is a plain line of
// its own above the fold (looseLines), so none is only in the fold.

import {
	type Piece,
	pieceOfFeature,
	pieceOfItem,
	pieceOfRow,
	piecesOfFile,
} from "./board-copy.ts";
import {
	type Html,
	h,
	idOf,
	joined,
	listed,
	mono,
	NOTHING,
	named,
	pair,
	plural,
	span,
} from "./board-html-parts.ts";
import { openDeps } from "./board-plan.ts";
import { type BoardRow, nameIn } from "./board-read.ts";
import type { BoardView } from "./board-view.ts";
import { gatesIn, isItself, plansIn, untoldAsk } from "./board-waiting.ts";
import type { MapItem } from "./map-file.ts";
import { approvalState } from "./status-artifacts.ts";

/** Something the cards say. */
export type Telling = {
	/** The pieces of work it touches (a Piece's `key`), and what each card says: a
	    sentence, or the other work it shares files with (told in one sentence). */
	readonly cards: readonly (
		| { readonly key: string; readonly says: Html }
		| { readonly key: string; readonly shares: Html }
	)[];
	/** Its plain words for when no card tells it; absent when the page says it anyway. */
	readonly plain?: Html;
};

export type Warning = Telling & {
	readonly title: string;
	readonly text: Html;
	readonly pairs: readonly Html[];
};

// ---- between worktrees -----------------------------------------------------------------

/** Other work in a few letters: its id on the map, else its name. */
const shortName = (work: { name: string; piece: Piece | null }): Html => {
	const { name, piece } = work;
	return piece?.item ? idOf(piece.item.id) : named(piece?.name ?? name);
};

const overlapWarnings = (view: BoardView): Warning[] => {
	const { fleet, worktrees: rows } = view.board;
	return fleet.overlaps.map((o): Warning => {
		const sides = o.worktrees.map((path) => {
			const row = rows.find((r) => r.path === path);
			const name = nameIn(rows, path);
			return { name, piece: row === undefined ? null : pieceOfRow(view, row) };
		});
		const cards = sides.flatMap(({ piece }, i) => {
			const other = sides[1 - i];
			return piece === null || other === undefined
				? []
				: [{ key: piece.key, shares: shortName(other) }];
		});
		const names = sides.map((s) => mono(s.name));
		const plain = sides.map((s) => named(s.piece?.name ?? s.name));
		return {
			title: "File overlap",
			text: h`${joined(names, " and ")} both plan to edit ${plural(o.paths.length, "shared file")}.`,
			pairs: [
				pair("files", joined(o.paths.map(mono))),
				pair("slices", joined(o.slices.map(mono))),
			],
			cards,
			plain: h`${joined(plain, " and ")} share files.`,
		};
	});
};

const conflictWarnings = (view: BoardView): Warning[] =>
	view.board.worktrees.flatMap((row): Warning[] => {
		const { rebase } = row;
		if (row.state !== "ok" || rebase?.status !== "blocked") return [];
		const piece = pieceOfRow(view, row);
		const says = h`Some files with open edits here also changed in the main version.`;
		return [
			{
				title: "Conflict",
				text: h`${mono(row.name)} has uncommitted changes to ${plural(rebase.files.length, "file")} that also changed on ${mono(row.behind_base?.ref ?? "its base")}.`,
				pairs: [pair("conflicting files", joined(rebase.files.map(mono)))],
				cards: piece === null ? [] : [{ key: piece.key, says }],
				plain: h`Some files with open edits in ${named(row.name)} also changed in the main version.`,
			},
		];
	});

const planWarnings = (view: BoardView): Warning[] => {
	const { fleet, worktrees: rows } = view.board;
	return fleet.drift.map(({ feature, worktrees }): Warning => {
		const { key, name } = pieceOfFeature(view, { slug: feature });
		const says = h`Its plan is not the same in every copy of the project.`;
		return {
			title: "Plan mismatch",
			text: h`The plan of ${mono(feature)} differs across ${plural(worktrees.length, "working copy", "working copies")}.`,
			pairs: [
				pair(
					"working copies",
					joined(worktrees.map((path) => mono(nameIn(rows, path)))),
				),
			],
			cards: [{ key, says }],
			plain: h`The plan of ${named(name)} is not the same in every copy of the project.`,
		};
	});
};

// ---- what could not be read --------------------------------------------------------------
// The Waiting section says above the fold that something could not be checked.

const unreadCopy = (row: BoardRow): Warning[] => {
	if (row.state === "ok" || row.state === "unknown (bare)") return [];
	const gone = row.state === "unknown (prunable)";
	return [
		{
			title: gone ? "Missing folder" : "Unreadable working copy",
			text: gone
				? h`The folder of ${mono(row.name)} is gone. Git still lists it and can clean it up.`
				: h`${mono(row.name)} could not be read.`,
			pairs: [pair("state", span(row.state))],
			cards: [],
		},
	];
};

const unreadAsk = (view: BoardView, row: BoardRow): Warning[] => {
	const why = untoldAsk(row);
	if (why === null) return [];
	const piece = pieceOfRow(view, row);
	const says = h`Odin could not tell if a question is open here.`;
	return [
		{
			title: "Unreadable question",
			text: h`Odin could not tell if a question is open in ${mono(row.name)}.`,
			pairs: [pair("reason", span(why))],
			cards: piece === null ? [] : [{ key: piece.key, says }],
		},
	];
};

/** The same words on the card of every piece of work the file is about. */
const cardsOf = (view: BoardView, file: string, says: Html) =>
	piecesOfFile(view, file).map(({ key }) => ({ key, says }));

/** The plans, flat briefs too, whose approval could not be told. */
const unreadApprovals = (view: BoardView): Warning[] =>
	plansIn(view)
		.filter(({ approval }) =>
			["unknown", "broken"].includes(approvalState(approval)),
		)
		.map(({ file, approval }) => ({
			title: "Unreadable approval",
			text: h`Odin could not tell if ${mono(file)} is approved.`,
			pairs: [pair("reason", span(approval))],
			cards: cardsOf(
				view,
				file,
				h`Odin could not tell if its plan is approved.`,
			),
		}));

const unreadAcceptances = (view: BoardView): Warning[] =>
	view.plans.features
		.flatMap((f) => f.slices)
		.flatMap(({ file, acceptance }) =>
			acceptance?.state === "broken"
				? [
						{
							title: "Unreadable acceptance",
							text: h`Odin could not tell if ${mono(file)} is accepted.`,
							pairs: [pair("reason", span(acceptance.reason))],
							cards: cardsOf(
								view,
								file,
								h`Odin could not tell if you accepted it.`,
							),
						},
					]
				: [],
		);

// ---- built steps ---------------------------------------------------------------------------

/** `words` on the cards the built slice `file` belongs to, and where no card is. */
const builtCards = (view: BoardView, file: string, words: string) => {
	const pieces = piecesOfFile(view, file);
	const says = (piece: Piece): Html =>
		isItself({ piece, on: file })
			? h`Built, ${words}`
			: h`A step of it is built, ${words}`;
	return {
		cards: pieces.map((piece) => ({ key: piece.key, says: says(piece) })),
		plain: h`A step of ${listed(pieces.map((p) => named(p.name)))} is built, ${words}`,
	};
};

/** Built slices whose checks found something, broke or could not be told. */
const checkWarnings = (view: BoardView): Warning[] =>
	gatesIn(view).flatMap(({ file, state, reason }): Warning[] => {
		const pairs = [pair("reason", span(reason))];
		switch (state) {
			case "failed":
				// The Waiting section says it above the fold.
				return [
					{
						title: "Failed check",
						text: h`A check of ${mono(file)} failed or could not finish.`,
						pairs,
						cards: [],
					},
				];
			case "fixing":
				return [
					{
						title: "Failed check",
						text: h`A check of ${mono(file)} found something to fix.`,
						pairs,
						...builtCards(view, file, "but a check found something to fix."),
					},
				];
			case "unknown":
				return [
					{
						title: "Not checked",
						text: h`Odin could not check if the proofs of ${mono(file)} are all there.`,
						pairs,
						...builtCards(
							view,
							file,
							"but Odin could not check if its proofs are all there.",
						),
					},
				];
			default:
				return [];
		}
	});

/** Built slices whose checks are still missing: no problem, an agent's next work. Without
    a map the slice's own line says it. */
export const owedOf = (view: BoardView): Telling[] =>
	view.mode === "features"
		? []
		: gatesIn(view)
				.filter((g) => g.state === "owed")
				.map((g) => builtCards(view, g.file, "checks still missing."));

/** The places whose plans or questions could not be read, and why. */
const unreadPlaces = (view: BoardView): Warning[] => {
	const own = view.mode === "features" ? view.board.features : [];
	const reasons = new Set([
		...("status" in own ? [own.reason] : []),
		...view.plans.unread,
	]);
	return [...reasons].map((why) => ({
		title: "Not checked",
		text: h`Some plans or questions could not be read.`,
		pairs: [pair("reason", span(why))],
		cards: [],
	}));
};

// ---- the maps --------------------------------------------------------------------------

/** A step marked finished although one it depends on is not (an `uncertain` map). */
const earlyWarnings = (items: readonly MapItem[]): Warning[] =>
	items.flatMap((item): Warning[] => {
		const open = item.status === "done" ? openDeps(item, items) : [];
		if (open.length === 0) return [];
		const names = listed(open.map((d) => named(d.title)));
		return [
			{
				title: "Finished too early",
				text: h`${named(item.title)} ${idOf(item.id)} is marked finished, but ${names} is not.`,
				pairs: [],
				cards: [
					{
						key: pieceOfItem(item).key,
						says: h`Marked finished before ${names}.`,
					},
				],
			},
		];
	});

const mapWarnings = (view: BoardView): Warning[] => {
	if (view.mode === "map-list")
		return view.board.maps
			.filter((m) => m.state === "broken")
			.map((m) => ({
				title: "Broken map",
				text: h`The map ${mono(m.path)} is broken. Run odin map check ${span(m.effort)} to see why.`,
				pairs: [],
				cards: [],
			}));
	if (view.mode === "features") return [];
	const { snapshot, items } = view.board;
	const early = earlyWarnings(items);
	if (snapshot?.status !== "broken") return early;
	const text = h`The saved copy of the GitHub issues could not be read.`;
	const pairs = [
		pair("file", mono(snapshot.path)),
		pair("reason", span(snapshot.reason)),
	];
	return [
		...early,
		{ title: "GitHub copy unreadable", text, pairs, cards: [], plain: text },
	];
};

/** Every problem of `view`, the ones between worktrees first. */
export const warningsOf = (view: BoardView): Warning[] => {
	const { worktrees: rows } = view.board;
	return [
		...overlapWarnings(view),
		...conflictWarnings(view),
		...planWarnings(view),
		...rows.flatMap(unreadCopy),
		...rows.flatMap((row) => unreadAsk(view, row)),
		...unreadApprovals(view),
		...unreadAcceptances(view),
		...checkWarnings(view),
		...unreadPlaces(view),
		...mapWarnings(view),
	];
};

// ---- above the fold ----------------------------------------------------------------------

const onceEach = (lines: readonly Html[]): Html[] => [
	...new Map(lines.map((line) => [line.html, line])).values(),
];

/** What the card of the piece `key` says of `tellings`, each thing once. */
export const warningsFor = (
	tellings: readonly Telling[],
	key: string,
): Html[] => {
	const mine = tellings.flatMap((w) => w.cards.filter((c) => c.key === key));
	const shares = mine.flatMap((c) => ("shares" in c ? [c.shares] : []));
	return onceEach([
		...(shares.length === 0 ? [] : [h`Shares files with ${listed(shares)}.`]),
		...mine.flatMap((c) => ("says" in c ? [c.says] : [])),
	]);
};

/** The keys of the pieces of work that have a place of their own on the page. */
const placesIn = (view: BoardView): Set<string> => {
	const pieces = {
		map: () => (view.mode === "map" ? view.board.items.map(pieceOfItem) : []),
		features: () => view.plans.features.map((f) => pieceOfFeature(view, f)),
		"map-list": () => [],
	}[view.mode]();
	return new Set(pieces.map((p) => p.key));
};

/** One plain line for each problem that no card tells. */
export const looseLines = (
	view: BoardView,
	tellings: readonly Telling[],
): Html => {
	const places = placesIn(view);
	const loose = tellings.filter((w) => !w.cards.some((c) => places.has(c.key)));
	const lines = onceEach(loose.flatMap((w) => w.plain ?? []));
	return lines.length === 0
		? NOTHING
		: h`<section class="loose">
${lines.map((line) => h`<p class="note">${line}</p>\n`)}</section>
`;
};
