// board-copy.ts — what `odin board`'s page calls a piece of work: the one owner of
// matching a feature folder or a branch to its map item. A wrong match is worse than
// none, so only these count, and when two items fit, none is taken:
//   1. the item whose `ref` is the file in question, else one whose `ref` lies in the
//      feature's folder: the only one being built, in review or open there;
//   2. the one item whose id the feature's or the branch's name starts with, when the id
//      has a form of its own (`b-05-kiln` is B-05; a bare `2` proves nothing, and
//      `v1-2-3-fix` is not v1.2), or whose id, whole title or `ref` file is that name.
// With no item it is called by its own title, else by a readable name without its date.

import { posix } from "node:path";
import type { BoardRow } from "./board-read.ts";
import type { BoardView } from "./board-view.ts";
import type { MapItem } from "./map-file.ts";

/** A repository path in one spelling: `/` separators, `./` and `..` folded. */
export const norm = (path: string): string =>
	posix.normalize(path.replaceAll("\\", "/"));

// ---- names ---------------------------------------------------------------------------

const DATE_STAMP = /^\d{4}-\d{2}-\d{2}(?:_\d{2}-\d{2}-\d{2})?[_-]/;

/** A feature folder's or a file's name without its date stamp. */
const bare = (name: string): string => name.replace(DATE_STAMP, "") || name;

/** `2026-11-20_09-10-11_heat-control` as `Heat control`. */
const readable = (name: string): string => {
	const text = bare(name).replaceAll(/[-_]+/g, " ").trim() || name;
	return text.charAt(0).toUpperCase() + text.slice(1);
};

const fileName = (path: string): string => posix.basename(norm(path), ".md");

/** A name whatever its capitals and separators: its words, each ended by one space. */
const slugOf = (text: string): string =>
	text
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean)
		.map((word) => `${word} `)
		.join("");

// ---- matching ------------------------------------------------------------------------

/** What is known of a piece of work: its feature folder, its branch, and the file its
    next step is about (`first` when that file decides which item is meant). */
type Work = {
	readonly slug: string;
	readonly branch?: string | null;
	readonly target?: { readonly file: string; readonly first: boolean } | null;
};

/** `named` when it is among `some`, else the only one there is, else none. */
const onlyOf = (
	some: readonly MapItem[],
	named: MapItem | undefined,
): MapItem | undefined => {
	if (named !== undefined && some.includes(named)) return named;
	return some.length === 1 ? some[0] : undefined;
};

const byFolder = (items: readonly MapItem[], work: Work): MapItem | null => {
	const folder = `.odin/artifacts/features/${work.slug}/`;
	const mine = items.filter((i) => norm(i.ref ?? "").startsWith(folder));
	const { target } = work;
	const named = mine.find((i) => norm(i.ref ?? "") === target?.file);
	const at = (status: MapItem["status"]) =>
		onlyOf(
			mine.filter((i) => i.status === status),
			named,
		);
	const open = mine.filter((i) => i.status !== "done");
	const order = [
		at("doing"),
		named,
		at("review"),
		onlyOf(open, named),
		onlyOf(mine, named),
	];
	const asked = target?.first ? named : undefined;
	return asked ?? order.find((i) => i !== undefined) ?? null;
};

/** An id no other name starts with by chance: letters, a separator and a number. */
const OWN_FORM = /^\p{L}[\p{L}\p{N}]*[-_.]\p{N}+$/u;

/** Whether the name `slug` starts with the id `start`, not followed by a number. */
const startsWithId = (slug: string, start: string): boolean =>
	slug.startsWith(start) && !/^\p{N}+ /u.test(slug.slice(start.length));

/** Whether `name` (a bare folder or branch name) is the item's (see the header). */
const isNameOf = (name: string, { id, title, ref }: MapItem): boolean => {
	const slug = slugOf(name);
	const start = slugOf(id);
	if (slug === "") return false;
	if (OWN_FORM.test(id) && startsWithId(slug, start)) return true;
	const full = [title, fileName(ref ?? "")].map(slugOf);
	return [start, ...full, ...full.map((f) => start + f)].includes(slug);
};

/** The map item that piece of work belongs to, or null when none, or more than one, fits. */
const itemOf = (items: readonly MapItem[], work: Work): MapItem | null => {
	const inFolder = byFolder(items, work);
	if (inFolder !== null) return inFolder;
	const names = [bare(work.slug), work.branch?.split("/").at(-1) ?? ""];
	const fitting = items.filter((i) => names.some((n) => isNameOf(n, i)));
	const [only] = fitting;
	return fitting.length === 1 && only !== undefined ? only : null;
};

/** A piece of work as the page names it: `key` is the same for the same work. */
export type Piece = {
	readonly key: string;
	readonly name: string;
	readonly item: MapItem | null;
};

export const pieceOfItem = (item: MapItem): Piece => ({
	key: `item:${item.id}`,
	name: item.title,
	item,
});

const titleIn = (view: BoardView, { slug }: Work): string | null => {
	if (view.mode !== "features") return null;
	const feature = view.plans.features.find((f) => f.slug === slug);
	return feature?.intent?.title ?? null;
};

const owns = (row: BoardRow, slug: string): boolean =>
	row.state === "ok" && row.current_by === "branch" && row.feature === slug;

const underOwnName = (view: BoardView, work: Work): Piece => ({
	key: `feature:${work.slug}`,
	name: titleIn(view, work) ?? readable(work.slug),
	item: null,
});

/** The piece of work the feature folder `work.slug` holds, whichever worktree or file
    it is seen from: the branch that owns the folder always has its say. */
export const pieceOfFeature = (view: BoardView, work: Work): Piece => {
	const owner = view.board.worktrees.find((r) => owns(r, work.slug));
	const branch = work.branch ?? owner?.branch ?? null;
	const item =
		view.mode === "map" ? itemOf(view.board.items, { ...work, branch }) : null;
	return item === null ? underOwnName(view, work) : pieceOfItem(item);
};

const FEATURE_FILE = /^\.odin\/artifacts\/features\/([^/]+)/;

/** The steps that ask a person to look at the file they name. */
const ASKING: ReadonlySet<string> = new Set([
	"approve",
	"re-approve",
	"reconcile",
]);

/** The piece of work a worktree's own branch is on, or null when it has none. */
export const pieceOfRow = (view: BoardView, row: BoardRow): Piece | null => {
	if (row.feature === null || !owns(row, row.feature)) return null;
	const file = row.next?.target;
	const first = ASKING.has(row.next?.action ?? "");
	return pieceOfFeature(view, {
		slug: row.feature,
		branch: row.branch,
		target: file ? { file: norm(file), first } : null,
	});
};

/** The whole worktree as a piece of work, for one that is on none. */
export const pieceOfCopy = (row: BoardRow): Piece => ({
	key: `copy:${row.path}`,
	name: row.name,
	item: null,
});

/** The piece of work a question in `row` is about: never a finished step, which has
    nothing left to ask, but then the feature under its own name. */
export const pieceAsked = (view: BoardView, row: BoardRow): Piece => {
	const piece = pieceOfRow(view, row) ?? pieceOfCopy(row);
	return piece.item?.status === "done" && row.feature !== null
		? underOwnName(view, { slug: row.feature })
		: piece;
};

/** The pieces of work the file `path` is about: every step whose `ref` it is, else its
    feature, else the document itself; none for a file that is not a document. */
export const piecesOfFile = (view: BoardView, path: string): Piece[] => {
	const file = norm(path);
	const items = view.mode === "map" ? view.board.items : [];
	const steps = items.filter((i) => i.ref && norm(i.ref) === file);
	if (steps.length > 0) return steps.map(pieceOfItem);
	const slug = FEATURE_FILE.exec(file)?.[1];
	if (slug !== undefined) return [pieceOfFeature(view, { slug })];
	return file.endsWith(".md")
		? [pieceOfFeature(view, { slug: fileName(file) })]
		: [];
};
