// board-copy.ts — the shared words of `odin board`'s page (the Tech Lead's copy spec,
// section 1): the step a branch-owning worktree is on, its stage in plain English, its
// uncommitted files, and which of nine kinds a worktree is (evaluated in one fixed
// order). All of it is read from the board alone.

import { posix } from "node:path";
import { type Html, h, plural, span } from "./board-html-parts.ts";
import type { BoardRow, Fleet } from "./board-read.ts";
import type { BoardView } from "./board-view.ts";
import type { MapItem } from "./map-file.ts";

/** A repository path in one spelling: `/` separators, `./` and `..` folded. */
export const norm = (path: string): string =>
	posix.normalize(path.replaceAll("\\", "/"));

const refOf = (item: MapItem): string | null =>
	item.ref === undefined ? null : norm(item.ref);

/** The first of `items` each test picks, in order. */
const firstOf = (
	items: readonly MapItem[],
	tests: readonly ((item: MapItem) => boolean)[],
): MapItem | undefined =>
	tests.reduce<MapItem | undefined>(
		(found, test) => found ?? items.find(test),
		undefined,
	);

const mapStep = (
	items: readonly MapItem[],
	row: BoardRow,
	slug: string,
): string | null => {
	const prefix = `.odin/artifacts/features/${slug}/`;
	const mine = items.filter((i) => refOf(i)?.startsWith(prefix));
	const target = row.next?.target ? norm(row.next.target) : null;
	const pick = firstOf(mine, [
		(i) => i.status === "doing",
		(i) => refOf(i) === target,
		(i) => i.status === "review",
		() => true,
	]);
	return pick?.title ?? null;
};

const featureStep = (view: BoardView, slug: string): string | null => {
	if (view.mode !== "features" || "status" in view.board.features) return null;
	const feature = view.board.features.find((f) => f.slug === slug);
	return feature === undefined ? null : (feature.intent?.title ?? slug);
};

/** The feature a worktree's own branch is on, else null. */
const ownedFeature = (row: BoardRow): string | null =>
	row.state === "ok" && row.current_by === "branch" ? row.feature : null;

/** The step a branch-owning worktree is on: its map item's title, its feature's
    title, else the feature's name; null for any other worktree. */
export const stepLabel = (row: BoardRow, view: BoardView): string | null => {
	const feature = ownedFeature(row);
	if (feature === null) return null;
	const label =
		view.mode === "map"
			? mapStep(view.board.items, row, feature)
			: featureStep(view, feature);
	return label ?? feature;
};

const STAGES: ReadonlyMap<string, string> = new Map([
	["discover", "exploring"],
	["explore", "exploring"],
	["research", "researching"],
	["design", "designing"],
	["plan", "planning"],
	["revise", "revising the plan"],
	["implement", "implementing"],
	["validate", "validating"],
	["diagnose", "diagnosing"],
	["deep-review", "reviewing"],
	["architectural-review", "reviewing architecture"],
	["pr", "preparing a pull request"],
	["commit", "committing"],
	["wayfinder", "updating the map"],
	["annotate", "updating guidance"],
	["issue", "filing an issue"],
	["changelog", "writing changelog"],
	["create-handoff", "handing off"],
	["resume-handoff", "handing off"],
]);

const ACTIONS: ReadonlyMap<string, string> = new Map([
	["implement", "implementing"],
	["draft", "drafting"],
	["handoff", "ready for next step"],
	["issue", "drafting an issue"],
]);

/** The worktree's stage in plain English, from its last stage, else its next step. */
export const stagePhrase = (row: BoardRow): Html | null => {
	const stage = row.last_stage;
	if (stage) {
		const phrase = STAGES.get(stage);
		return phrase === undefined ? h`running ${span(stage)}` : h`${phrase}`;
	}
	const phrase = row.next === null ? undefined : ACTIONS.get(row.next.action);
	return phrase === undefined ? null : h`${phrase}`;
};

const dirtyCount = (dirty: BoardRow["dirty"]): number =>
	(dirty?.changed ?? 0) + (dirty?.untracked ?? 0);

/** Its uncommitted files (`1 edited, 2 new`), null when clean or unknown. */
export const dirtyPhrase = (dirty: BoardRow["dirty"]): Html | null => {
	if (dirty === null) return null;
	const { changed, untracked } = dirty;
	if (changed > 0 && untracked > 0)
		return h`<span>${changed}</span> edited, <span>${untracked}</span> new`;
	if (changed > 0) return plural(changed, "edited file");
	return untracked > 0 ? plural(untracked, "new file") : null;
};

export type Kind =
	| "bare"
	| "prunable"
	| "unreadable"
	| "waiting-human"
	| "waiting-lead"
	| "working"
	| "no-step-editing"
	| "base-idle"
	| "no-step-clean";

const isBase = (row: BoardRow): boolean => {
	const base = row.behind_base;
	return base?.status === "ok" && row.name === base.ref;
};

/** A readable row that waits on no one: working, editing, or idle. */
const idleKind = (row: BoardRow): Kind => {
	if (ownedFeature(row) !== null) return "working";
	if (dirtyCount(row.dirty) > 0) return "no-step-editing";
	return isBase(row) ? "base-idle" : "no-step-clean";
};

const WAITING_KIND: { readonly [who: string]: Kind } = {
	human: "waiting-human",
	lead: "waiting-lead",
};

const okKind = (row: BoardRow): Kind =>
	WAITING_KIND[row.waiting_on?.who ?? ""] ?? idleKind(row);

/** Which kind of worktree `row` is, by the spec's fixed order. */
export const classifyRow = (row: BoardRow): Kind => {
	if (row.state === "unknown (bare)") return "bare";
	if (row.state === "unknown (prunable)") return "prunable";
	return row.state === "ok" ? okKind(row) : "unreadable";
};

/** Its base when it is behind it, else null. */
export const behindOf = (row: BoardRow) => {
	const base = row.behind_base;
	return base?.status === "ok" && base.behind > 0 ? base : null;
};

export const conflicted = (row: BoardRow): boolean =>
	row.rebase?.status === "blocked";

export const overlapped = (row: BoardRow, fleet: Fleet): boolean =>
	fleet.overlaps.some((o) => o.worktrees.includes(row.path));
