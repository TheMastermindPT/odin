// board-html.ts — `odin board`'s HTML page, one self-contained file rendered only from
// the board (board-read.ts), to the approved "Action Inbox" design and the Tech Lead's
// copy spec: a header with a three-sentence Brief (board-brief.ts), then Waiting on you
// (board-waiting.ts), What each agent is doing (board-agents.ts), a Heads-up group only
// when there is a hazard (board-headsup.ts), the effort's progress (board-progress.ts)
// or the features or maps (board-catalog.ts), and a one-line footer. No script, no
// handler, no link but an issue's http(s) URL from the offline snapshot; a CSP meta
// allows inline style only. Every value goes through board-html-parts.ts `h`, which
// escapes it. Relative times are told against `now`, so a test can fix the clock.

import { agentsSection } from "./board-agents.ts";
import { briefOf } from "./board-brief.ts";
import { featuresSection, listSection } from "./board-catalog.ts";
import { headsUpSection } from "./board-headsup.ts";
import { type Html, h, NOTHING, page, span } from "./board-html-parts.ts";
import { mapProgressSection } from "./board-progress.ts";
import type { MapBoard } from "./board-read.ts";
import { BOARD_CSS } from "./board-style.ts";
import type { BoardView, Ctx } from "./board-view.ts";
import { type Waiting, waitingOf, waitingSection } from "./board-waiting.ts";

export type { BoardView } from "./board-view.ts";

const titleOf = (view: BoardView): string => {
	switch (view.mode) {
		case "map":
			return view.board.map.title;
		case "features":
			return "Features";
		case "map-list":
			return "Choose an effort map";
	}
};

const header = (title: string, brief: Html): Html =>
	h`<header class="top"><div class="head"><h1>${title}</h1>
<span class="head-hint">Click any row for technical details</span></div>
${brief}</header>
`;

const progressOf = (view: BoardView, waiting: Waiting): Html => {
	switch (view.mode) {
		case "map":
			return mapProgressSection(view.board, waiting);
		case "features":
			return featuresSection(view.board);
		case "map-list":
			return listSection(view.board);
	}
};

const snapshotNote = (board: MapBoard): Html => {
	const { snapshot, map } = board;
	switch (snapshot?.status) {
		case "present":
			return h` · GitHub synced ${span(snapshot.fetched_at)}`;
		case "missing":
			return h` · GitHub issues not synced yet (run odin map sync ${span(map.effort)})`;
		case "broken":
			return h` · GitHub sync file unreadable`;
		default:
			return NOTHING;
	}
};

const footer = (view: BoardView): Html => {
	const left =
		view.mode === "map"
			? h`Built from local git and docs/maps/${span(view.board.map.effort)}.md${snapshotNote(view.board)}`
			: h`Built from local git`;
	return h`<footer class="foot"><span>${left}</span>
<span>Run git fetch for newer remote commits</span></footer>
`;
};

/** The whole page of `view`, a complete HTML document, with times told at `now`. */
export const renderBoardHtml = (view: BoardView, now = Date.now()): string => {
	const ctx: Ctx = { view, now };
	const waiting = waitingOf(ctx);
	const title = titleOf(view);
	const body = h`${header(title, briefOf(ctx, waiting))}${waitingSection(waiting)}${agentsSection(ctx)}${headsUpSection(view)}${progressOf(view, waiting)}${footer(view)}`;
	return page(title, BOARD_CSS, body);
};
