// board-view.ts — what `odin board` is rendered from: one of the three views
// (board-read.ts) and its board.

import type { FeaturesBoard, ListBoard, MapBoard } from "./board-read.ts";

export type BoardView =
	| { readonly mode: "map"; readonly board: MapBoard }
	| { readonly mode: "features"; readonly board: FeaturesBoard }
	| { readonly mode: "map-list"; readonly board: ListBoard };
