// board-view.ts — what `odin board`'s page is rendered from: one of the three views
// (board-read.ts) and the clock its relative times are told against.

import type { FeaturesBoard, ListBoard, MapBoard } from "./board-read.ts";

/** What the page is rendered from: a view and its board. */
export type BoardView =
	| { readonly mode: "map"; readonly board: MapBoard }
	| { readonly mode: "features"; readonly board: FeaturesBoard }
	| { readonly mode: "map-list"; readonly board: ListBoard };

/** The view and the clock (ms) every section of the page is rendered with. */
export type Ctx = { readonly view: BoardView; readonly now: number };
