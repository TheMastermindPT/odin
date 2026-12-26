// board-waiting.ts — what waits for the developer on `odin board`'s page: one entry per
// piece of work, with everything that waits in it and what to do about it. In order: an
// agent's open question, a map step blocked on the human, a plan without an approval, a
// plan that changed after it, a built step whose check failed, one whose record shows every proof
// (board-gates.ts), one whose acceptance no longer counts, and files Odin cannot reconcile.
// Every plan the page knows is looked at (board-plans.ts), not only the current feature's.
// Several worktrees can share one gitignored `.odin/`, so a file waits once however many
// name it. What Odin could not check is always said, and nothing is called calm then.

import {
	norm,
	type Piece,
	pieceAsked,
	pieceOfCopy,
	pieceOfItem,
	pieceOfRow,
	piecesOfFile,
} from "./board-copy.ts";
import { type Gate, gateOf, isAwaiting } from "./board-gates.ts";
import {
	clock,
	type Html,
	h,
	idOf,
	joined,
	NOTHING,
	named,
	plural,
	section,
} from "./board-html-parts.ts";
import type { BoardRow } from "./board-read.ts";
import type { BoardView } from "./board-view.ts";
import {
	approvalState,
	type FileView,
	isApproved,
	openSlices,
} from "./status-artifacts.ts";
import { IN_REVIEW } from "./status-next.ts";

type Kind =
	| "question"
	| "blocked"
	| "approve"
	| "re-approve"
	| "failed"
	| "accept"
	| "accept-again"
	| "reconcile";

/** One thing that waits: `on` is what it is about, the same for the same thing. */
type Note = {
	readonly kind: Kind;
	readonly piece: Piece;
	readonly on: string;
	/** When a question was asked (ISO). */
	readonly at?: string;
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
		const piece = pieceAsked(view, row);
		return [{ kind: "question", piece, on: row.path, at: waiting.asked_at }];
	});

const APPROVAL_KIND: { readonly [state: string]: Kind } = {
	none: "approve",
	reopens: "re-approve",
};

/** A file someone approves: a feature's intent or slice, or a flat brief. */
type Plan = Pick<FileView, "file" | "status" | "approval">;

export const plansIn = ({ plans }: BoardView): Plan[] => [
	...plans.features.flatMap((f) => [
		...(f.intent === null ? [] : [f.intent]),
		...f.slices,
	]),
	...plans.briefs.flatMap(({ file, status, approval }) =>
		approval === undefined ? [] : [{ file, status, approval }],
	),
];

/** `kind` for every piece of work the file is about. */
const fileNotes = (view: BoardView, kind: Kind, file: string): Note[] =>
	piecesOfFile(view, file).map((piece) => ({ kind, piece, on: file }));

/** True for a plan that is no draft: approved once, or written and in review. */
const isWritten = ({ approval, status }: Plan): boolean =>
	approval !== "none" || IN_REVIEW.has(status);

/** Plans that changed after their approval, and written ones that have none. */
const planNotes = (view: BoardView): Note[] =>
	plansIn(view)
		.filter(isWritten)
		.flatMap(({ file, approval }) => {
			const kind = APPROVAL_KIND[approval];
			return kind === undefined ? [] : fileNotes(view, kind, file);
		});

/** What the proofs say of every built slice nobody accepted yet. */
export const gatesIn = ({ plans }: BoardView): Gate[] =>
	plans.features.flatMap((f) =>
		f.slices.filter(isAwaiting).map((s) => gateOf(plans.gates, s.file)),
	);

const GATE_KIND: { readonly [state: string]: Kind } = {
	ready: "accept",
	failed: "failed",
};

/** Built slices that need the developer: to look at a failed check, to accept, or to
    accept again. One whose proofs are still missing waits for an agent. */
const builtNotes = (view: BoardView): Note[] => {
	const judged = gatesIn(view).flatMap(({ file, state }) => {
		const kind = GATE_KIND[state];
		return kind === undefined ? [] : fileNotes(view, kind, file);
	});
	const again = view.plans.features
		.flatMap((f) => openSlices(f.slices))
		.filter((s) => s.acceptance?.state === "void")
		.flatMap((s) => fileNotes(view, "accept-again", s.file));
	return [...judged, ...again];
};

/** Steps blocked on the developer, and steps begun on a plan without an approval. */
const mapNotes = (view: BoardView): Note[] => {
	if (view.mode !== "map") return [];
	const { items, drift } = view.board;
	const blocked = items
		.filter((i) => i.status === "blocked" && i.owner === "human")
		.map((i): Note => ({ kind: "blocked", piece: pieceOfItem(i), on: i.id }));
	const unapproved = drift.flatMap((d): Note[] => {
		if (!("ref" in d)) return [];
		const kind = APPROVAL_KIND[d.approval];
		return kind === undefined ? [] : fileNotes(view, kind, d.ref);
	});
	return [...blocked, ...unapproved];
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
		const named = target === null ? [] : fileNotes(view, kind, target);
		const piece = pieceOfRow(view, row) ?? pieceOfCopy(row);
		return named.length > 0 ? named : [{ kind, piece, on: target ?? row.path }];
	});

/** The plans a session repairs before anyone is asked, as `odin next` says: each with a
    fault in its contract, and the intent whose yes would cover such a slice. */
const repairedFirst = ({ plans }: BoardView): string[] =>
	plans.features.flatMap(({ intent, slices }) => {
		const beside = slices.filter((s) => s.contract_faults !== undefined);
		const isIntentToo =
			intent?.contract_faults !== undefined || beside.some(isWritten);
		return [
			...beside.map((s) => s.file),
			...(intent !== null && isIntentToo ? [intent.file] : []),
		];
	});

/** Whether a note holds: one on a plan whose own copy is approved comes from a copy that
    is out of date, and one on a plan that a session repairs first asks nobody yet. */
const holdsIn = (view: BoardView): ((note: Note) => boolean) => {
	const settled = new Set([
		...plansIn(view)
			.filter((p) => isApproved(p.approval))
			.map((p) => p.file),
		...repairedFirst(view),
	]);
	return ({ kind, on }) =>
		!(kind === "approve" || kind === "re-approve") || !settled.has(norm(on));
};

const ORDER: readonly Kind[] = [
	"question",
	"blocked",
	"approve",
	"re-approve",
	"failed",
	"accept",
	"accept-again",
	"reconcile",
];

/** Everything that waits for the developer, one entry per piece of work. */
export const waitingOf = (view: BoardView): Waiting[] => {
	const pieces = new Map<string, Map<string, Note>>();
	const all = [
		...questionsOf(view),
		...mapNotes(view),
		...planNotes(view),
		...builtNotes(view),
		...stepNotes(view),
	];
	for (const note of all.filter(holdsIn(view))) {
		const { key } = note.piece;
		const mine = pieces.get(key) ?? new Map<string, Note>();
		const on = `${note.kind} ${norm(note.on)}`;
		if (!mine.has(on)) mine.set(on, note);
		pieces.set(key, mine);
	}
	const rank = (n: Note) => ORDER.indexOf(n.kind);
	return [...pieces.values()].flatMap((mine) => {
		const notes = [...mine.values()].toSorted((a, b) => rank(a) - rank(b));
		const [first] = notes;
		return first === undefined ? [] : [{ piece: first.piece, notes }];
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
	notes.some((n) => n.piece.item?.status === "done")
		? h`it is marked finished, but `
		: NOTHING;

/** Whether the file that waits is the map step's own, not one of several in it. */
export const isItself = ({ piece, on }: Pick<Note, "piece" | "on">): boolean =>
	piece.item?.ref !== undefined && norm(piece.item.ref) === norm(on);

/** The steps that wait, and that they are built. */
const built = (notes: readonly Note[], also: Html): Html =>
	h`${finishedBut(notes)}${its(notes, notes.every(isItself) ? "it" : "a step of it", "steps")} ${notes.length === 1 ? "is" : "are"} ${also}built`;

const SAY: { readonly [K in Kind]: Say } = {
	question: asked,
	blocked: (_, also) => h`it is ${also}blocked and waits for your decision.`,
	approve: (n, also) =>
		h`${finishedBut(n)}${its(n, "its plan", "plans")} ${also}${n.length === 1 ? "has" : "have"} no approval yet.`,
	"re-approve": (n, also) =>
		h`${finishedBut(n)}${its(n, "its plan", "plans")} ${also}changed after ${n.length === 1 ? "it was approved, so it needs" : "they were approved, so they need"} your yes again.`,
	failed: (n, also) =>
		h`${built(n, also)}, but a check of ${n.length === 1 ? "it" : "them"} failed or could not finish, so you decide what happens.`,
	accept: (n, also) =>
		h`${built(n, also)} and ${n.length === 1 ? "the record shows every proof, so have it reviewed or accept it" : "the record shows every proof, so have them reviewed or accept them"}.`,
	"accept-again": (n, also) =>
		h`${built(n, also)}, but your earlier yes to ${n.length === 1 ? "it no longer counts, so it needs" : "them no longer counts, so they need"} a new one.`,
	reconcile: (_, also) =>
		h`Odin ${also}found files that it cannot read or that do not agree.`,
};

const DO: { readonly [K in Kind]: string } = {
	question: "Answer in the window where you started the work.",
	blocked: "Tell Odin what you decided.",
	approve: "Ask Odin to show you the plan, then say yes or what to change.",
	"re-approve": "Ask Odin what changed in the plan, then say yes or no.",
	failed: "Ask Odin what the check found, then tell it what to do.",
	accept: "Ask Odin for a review, or try it and tell Odin that you accept it.",
	"accept-again": "Ask Odin what changed, then tell it if you still accept it.",
	reconcile: "Ask Odin which files these are and settle it first.",
};

const SHORT: { readonly [K in Kind]: string } = {
	question: "Waiting for your answer",
	blocked: "Waiting for your decision",
	approve: "Waiting for your yes to its plan",
	"re-approve": "Waiting for your yes to its changed plan",
	failed: "A check failed, waiting for your decision",
	accept: "Have it reviewed or accept it",
	"accept-again": "Waiting for you to accept it again",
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

/** Whether some plan, approval or acceptance, or a question, could not be read. */
const hasUnread = (view: BoardView): boolean =>
	view.plans.unread.length > 0 ||
	(view.mode === "features" && "status" in view.board.features) ||
	plansIn(view).some(({ approval }) =>
		["unknown", "broken"].includes(approvalState(approval)),
	) ||
	view.plans.features.some((f) =>
		f.slices.some((s) => s.acceptance?.state === "broken"),
	);

/** What Odin could not check, or null when it checked everything. */
const uncheckedOf = (view: BoardView): Html | null => {
	const untold = view.board.worktrees.filter(isUntold).length;
	const copies = h`${plural(untold, "copy", "copies")} of the project`;
	const parts = [
		...(untold === 0 ? [] : [copies]),
		...(hasUnread(view) ? [h`every plan and question`] : []),
		...(gatesIn(view).some((g) => g.state === "unknown")
			? [h`every built step`]
			: []),
	];
	return parts.length === 0 ? null : joined(parts, " or ");
};

const calm = (unchecked: Html | null): Html =>
	unchecked === null
		? h`<p class="calm">No open question, and no plan that needs your yes.</p>
`
		: h`<p class="paper calm">Odin found nothing that waits for you, but it could not check ${unchecked}, so something may still wait for you. The last part of this page says why.</p>
`;

export const waitingSection = (
	view: BoardView,
	waiting: readonly Waiting[],
	now: number,
): Html => {
	const unchecked = uncheckedOf(view);
	if (waiting.length === 0)
		return section("Waiting for you", NOTHING, calm(unchecked));
	const more =
		unchecked === null
			? NOTHING
			: h`<p class="note">Odin could not check ${unchecked}, so something may still wait for you. The last part of this page says why.</p>
`;
	return h`<section class="you paper"><h2>Waiting for you</h2>
<ul>
${waiting.map((w) => entryOf(w, now))}</ul>
${more}</section>
`;
};
