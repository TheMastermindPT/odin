// board-copy.ts — what `odin board`'s page calls a piece of work: the one owner of
// matching a feature folder or a branch to its map item:
//   1. the items whose `ref` lies in the feature's folder: the one the next step is
//      about, else the one being built, in review, or the first;
//   2. else the one item whose id starts the feature's or the branch's name and shares a
//      word with it (`b-05-kiln-log` is B-05 `On-site kiln log`), or whose title or
//      `ref` file has the same name. When two items fit, none is taken.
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

/** A name as its words, in lower case. */
type Words = readonly string[];

const wordsOf = (text: string): Words =>
	text
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean);

/** The words of `name` after the id it starts with, or null when it does not. */
const afterId = (name: Words, id: Words): Words | null =>
	id.length > 0 && id.every((word, i) => name[i] === word)
		? name.slice(id.length)
		: null;

// ---- matching ------------------------------------------------------------------------

/** What is known of a piece of work: its feature folder, its branch, and the file its
    next step is about (`first` when that file decides which item is meant). */
type Work = {
	readonly slug: string;
	readonly branch?: string | null;
	readonly target?: { readonly file: string; readonly first: boolean } | null;
};

const byFolder = (items: readonly MapItem[], work: Work): MapItem | null => {
	const folder = `.odin/artifacts/features/${work.slug}/`;
	const mine = items.filter(
		(i) => i.ref !== undefined && norm(i.ref).startsWith(folder),
	);
	const { target } = work;
	const named = mine.find((i) => target && norm(i.ref ?? "") === target.file);
	const doing = mine.find((i) => i.status === "doing");
	const review = mine.find((i) => i.status === "review");
	const order = target?.first
		? [named, doing, review, mine[0]]
		: [doing, named, review, mine[0]];
	return order.find((i) => i !== undefined) ?? null;
};

/** Whether `name` (a bare folder or branch name) is the item's: by its id and a shared
    word, or by the whole name. */
const isNameOf = (name: Words, item: MapItem): boolean => {
	const id = wordsOf(item.id);
	const file = wordsOf(fileName(item.ref ?? ""));
	const full = [wordsOf(item.title), file, afterId(file, id) ?? []];
	const rest = /\d/.test(item.id) ? afterId(name, id) : null;
	if (rest === null)
		return name.length > 0 && full.some((f) => f.join(" ") === name.join(" "));
	const known = new Set(full.flat().filter((word) => word.length > 2));
	return rest.length === 0 || rest.some((word) => known.has(word));
};

/** The map item that piece of work belongs to, or null when none, or more than one, fits. */
const itemOf = (items: readonly MapItem[], work: Work): MapItem | null => {
	const inFolder = byFolder(items, work);
	if (inFolder !== null) return inFolder;
	const branch = work.branch?.split("/").at(-1) ?? "";
	const names = [bare(work.slug), branch].map(wordsOf);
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
	if (view.mode !== "features" || "status" in view.board.features) return null;
	const feature = view.board.features.find((f) => f.slug === slug);
	return feature?.intent?.title ?? null;
};

const owns = (row: BoardRow, slug: string): boolean =>
	row.state === "ok" && row.current_by === "branch" && row.feature === slug;

/** The piece of work the feature folder `work.slug` holds, whichever worktree or file
    it is seen from: the branch that owns the folder always has its say. */
export const pieceOfFeature = (view: BoardView, work: Work): Piece => {
	const owner = view.board.worktrees.find((r) => owns(r, work.slug));
	const branch = work.branch ?? owner?.branch ?? null;
	const item =
		view.mode === "map" ? itemOf(view.board.items, { ...work, branch }) : null;
	if (item !== null) return pieceOfItem(item);
	return {
		key: `feature:${work.slug}`,
		name: titleIn(view, work) ?? readable(work.slug),
		item: null,
	};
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

/** The piece of work the file `path` is about: its feature's, else the document itself;
    null for a file that is not a document. */
export const pieceOfFile = (view: BoardView, path: string): Piece | null => {
	const file = norm(path);
	const slug = FEATURE_FILE.exec(file)?.[1];
	if (slug !== undefined)
		return pieceOfFeature(view, { slug, target: { file, first: true } });
	return file.endsWith(".md")
		? pieceOfFeature(view, { slug: fileName(file) })
		: null;
};

/** The whole worktree as a piece of work, for one that is on none. */
export const pieceOfCopy = (row: BoardRow): Piece => ({
	key: `copy:${row.path}`,
	name: row.name,
	item: null,
});
