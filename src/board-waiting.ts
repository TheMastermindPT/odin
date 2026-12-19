// board-waiting.ts — what waits for the developer on `odin board`'s page: one entry per
// piece of work, with everything that waits in it and what to do about it. In order: an
// agent's open question, a map step blocked on the human, a plan without an approval, a
// plan that changed after it, a built step to accept, and files Odin cannot reconcile.
// Several worktrees can share one gitignored `.odin/`, so a file waits once however many
// name it. Where Odin could not tell, the page says so and never that nothing waits.

import {
	norm,
	type Piece,
	pieceOfCopy,
	pieceOfFeature,
	pieceOfFile,
	pieceOfItem,
	pieceOfRow,
} from "./board-copy.ts";
import {
	clock,
	type Html,
	h,
	idOf,
	NOTHING,
	named,
	plural,
	section,
} from "./board-html-parts.ts";
import type { BoardRow, MapBoard } from "./board-read.ts";
import type { BoardView } from "./board-view.ts";
import type { FeatureView } from "./status-artifacts.ts";

type Kind =
	| "question"
	| "blocked"
	| "approve"
	| "re-approve"
	| "accept"
	| "reconcile";

/** One thing that waits: `on` is what it is about, the same for the same thing. */
type Note = {
	readonly kind: Kind;
	readonly piece: Piece;
	readonly on: string;
	/** When a question was asked (ISO). */
	readonly at?: string;
	/** The work is already marked finished. */
	readonly finished?: boolean;
};

/** Everything that waits in one piece of work. */
export type Waiting = {
	readonly piece: Piece;
	readonly notes: readonly Note[];
};

// ---- what waits ----------------------------------------------------------------------

const questionsOf = (view: BoardView): Note[] =>
	view.board.worktrees.flatMap((row): Note[] => {
		const { waiting_on: waiting } = row;
		if (row.state !== "ok" || waiting?.who !== "human") return [];
		const piece = pieceOfRow(view, row) ?? pieceOfCopy(row);
		return [{ kind: "question", piece, on: row.path, at: waiting.asked_at }];
	});

const APPROVAL_KIND: { readonly [state: string]: Kind } = {
	none: "approve",
	reopens: "re-approve",
};

const mapNotes = (board: MapBoard): Note[] => {
	const blocked = board.items
		.filter((i) => i.status === "blocked" && i.owner === "human")
		.map((i): Note => ({ kind: "blocked", piece: pieceOfItem(i), on: i.id }));
	const unapproved = board.drift.flatMap((d): Note[] => {
		if (!("ref" in d)) return [];
		const item = board.items.find((i) => i.id === d.item);
		const kind = APPROVAL_KIND[d.approval];
		if (item === undefined || kind === undefined) return [];
		const finished = item.status === "done";
		return [{ kind, piece: pieceOfItem(item), on: d.ref, finished }];
	});
	return [...blocked, ...unapproved];
};

/** Slices that are built and wait for the developer to accept them (again). */
const acceptNotes = (
	view: BoardView,
	features: readonly FeatureView[],
): Note[] =>
	features.flatMap((f) =>
		f.slices
			.filter((s) => ["awaiting", "void"].includes(s.acceptance?.state ?? ""))
			.map((s) => ({
				kind: "accept",
				piece: pieceOfFeature(view, { slug: f.slug }),
				on: s.file,
			})),
	);

const viewNotes = (view: BoardView): Note[] => {
	if (view.mode === "map") return mapNotes(view.board);
	if (view.mode !== "features" || "status" in view.board.features) return [];
	return acceptNotes(view, view.board.features);
};

const STEP_KIND: { readonly [action: string]: Kind } = {
	approve: "approve",
	"re-approve": "re-approve",
	reconcile: "reconcile",
};

/** What each worktree's next step asks of a person. */
const stepNotes = (view: BoardView): Note[] =>
	view.board.worktrees.flatMap((row): Note[] => {
		const kind = STEP_KIND[row.next?.action ?? ""];
		if (row.state !== "ok" || kind === undefined) return [];
		const target = row.next?.target ?? null;
		const piece =
			(target === null ? null : pieceOfFile(view, target)) ??
			pieceOfRow(view, row) ??
			pieceOfCopy(row);
		return [{ kind, piece, on: target ?? row.path }];
	});

const ORDER: readonly Kind[] = [
	"question",
	"blocked",
	"approve",
	"re-approve",
	"accept",
	"reconcile",
];

/** Everything that waits for the developer, one entry per piece of work. */
export const waitingOf = (view: BoardView): Waiting[] => {
	const seen = new Set<string>();
	const pieces = new Map<string, Note[]>();
	const all = [...questionsOf(view), ...viewNotes(view), ...stepNotes(view)];
	for (const note of all) {
		const on = `${note.kind} ${norm(note.on)}`;
		if (seen.has(on)) continue;
		seen.add(on);
		const mine = pieces.get(note.piece.key) ?? [];
		pieces.set(note.piece.key, [...mine, note]);
	}
	const rank = (n: Note) => ORDER.indexOf(n.kind);
	return [...pieces.values()].flatMap((notes) => {
		const [first, ...rest] = notes.toSorted((a, b) => rank(a) - rank(b));
		return first === undefined
			? []
			: [{ piece: first.piece, notes: [first, ...rest] }];
	});
};

// ---- its words -----------------------------------------------------------------------

/** What is said of the `notes` of one kind: `also` when another kind was said before. */
type Say = (notes: readonly Note[], also: Html, now: number) => Html;

const isSameYear = (a: number, b: number): boolean =>
	new Date(a).getFullYear() === new Date(b).getFullYear();

const its = (notes: readonly Note[], one: string, many: string): Html =>
	notes.length === 1
		? h`${one}`
		: h`<span>${notes.length}</span> of its ${many}`;

const asked: Say = (notes, _, now) => {
	const times = notes.map((n) => Date.parse(n.at ?? ""));
	const last = Math.max(...times);
	const when = Number.isNaN(last)
		? h`, but the time could not be read`
		: h` on ${clock(last, !isSameYear(last, now))}`;
	return notes.length === 1
		? h`an agent asked you a question${when}.`
		: h`agents asked you <span>${notes.length}</span> questions, the last${when}.`;
};

const finishedBut = (notes: readonly Note[]): Html =>
	notes.some((n) => n.finished) ? h`it is marked finished, but ` : NOTHING;

const SAY: { readonly [K in Kind]: Say } = {
	question: asked,
	blocked: (_, also) => h`it is ${also}blocked and waits for your decision.`,
	approve: (n, also) =>
		h`${finishedBut(n)}${its(n, "its plan", "plans")} ${also}${n.length === 1 ? "has" : "have"} no approval yet.`,
	"re-approve": (n, also) =>
		h`${finishedBut(n)}${its(n, "its plan", "plans")} ${also}changed after it was approved, so it needs your yes again.`,
	accept: (n, also) =>
		h`${its(n, "a step of it", "steps")} ${also}${n.length === 1 ? "is" : "are"} built and ${n.length === 1 ? "waits" : "wait"} for you to accept ${n.length === 1 ? "it" : "them"}.`,
	reconcile: (_, also) =>
		h`Odin ${also}found files that it cannot read or that do not agree.`,
};

const DO: { readonly [K in Kind]: string } = {
	question: "Answer in the window where you started the work.",
	blocked: "Tell Odin what you decided.",
	approve: "Ask Odin to show you the plan, then say yes or what to change.",
	"re-approve": "Ask Odin what changed in the plan, then say yes or no.",
	accept: "Try what was built, then tell Odin if you accept it.",
	reconcile: "Ask Odin which files these are and settle it first.",
};

const SHORT: { readonly [K in Kind]: string } = {
	question: "Waiting for your answer",
	blocked: "Waiting for your decision",
	approve: "Waiting for your yes to its plan",
	"re-approve": "Waiting for your yes to its changed plan",
	accept: "Waiting for you to accept it",
	reconcile: "Odin found files that do not fit together",
};

const kindsOf = ({ notes }: Waiting): Kind[] => [
	...new Set(notes.map((n) => n.kind)),
];

/** What its card says: the most pressing thing that waits in it. */
export const shortOf = (waiting: Waiting): string => {
	const [first = "question"] = kindsOf(waiting);
	return SHORT[first];
};

/** Template words as their own sentence, with a capital. */
const sentence = ({ html }: Html): Html => ({
	html: html.replace(/^[a-z]/, (c) => c.toUpperCase()),
});

const entryOf = (waiting: Waiting, now: number): Html => {
	const { piece, notes } = waiting;
	const kinds = kindsOf(waiting);
	const said = kinds.map((kind, i) =>
		SAY[kind](
			notes.filter((n) => n.kind === kind),
			i === 0 ? NOTHING : h`also `,
			now,
		),
	);
	const id = piece.item === null ? NOTHING : h` ${idOf(piece.item.id)}`;
	const [first = NOTHING, ...rest] = said;
	return h`<li><div><p><b>${named(piece.name)}</b>${id}: ${first}</p>
${rest.map((s) => h`<p class="more">${sentence(s)}</p>`)}</div>
<div class="do">${kinds.map((kind) => h`<p>${DO[kind]}</p>`)}</div></li>
`;
};

// ---- what could not be told ----------------------------------------------------------

/** Why Odin cannot tell whether a question is open in `row`, or null when it can
    (status-waiting.ts words it `open ask: <why>`). */
export const untoldAsk = (row: BoardRow): string | null => {
	const { waiting_on: waiting } = row;
	return waiting?.who === "unknown" && waiting.reason.startsWith("open ask: ")
		? waiting.reason
		: null;
};

const isUntold = (row: BoardRow): boolean =>
	(row.state !== "ok" && row.state !== "unknown (bare)") ||
	untoldAsk(row) !== null;

const calm = (view: BoardView): Html => {
	const untold = view.board.worktrees.filter(isUntold).length;
	if (untold > 0)
		return h`<p class="paper calm">Odin found nothing that waits for you, but it could not check ${plural(untold, "copy", "copies")} of the project. The last part of this page says why.</p>
`;
	if (view.mode === "features" && "status" in view.board.features)
		return h`<p class="paper calm">No open question. Odin could not read the plans, so one may still need your yes.</p>
`;
	return h`<p class="calm">No open question, and no plan that needs your yes.</p>
`;
};

export const waitingSection = (
	view: BoardView,
	waiting: readonly Waiting[],
	now: number,
): Html =>
	waiting.length === 0
		? section("Waiting for you", NOTHING, calm(view))
		: h`<section class="you paper"><h2>Waiting for you</h2>
<ul>
${waiting.map((w) => entryOf(w, now))}</ul></section>
`;
