// board-view.ts — what `odin board` is rendered from: one of the three views
// (board-read.ts) with its board, and the plans beside it (board-plans.ts), which only
// the page reads: the command's data holds the board alone.

import type { Plans } from "./board-plans.ts";
import type { FeaturesBoard, ListBoard, MapBoard } from "./board-read.ts";

type Beside = { readonly plans: Plans };

export type MapView = Beside & {
	readonly mode: "map";
	readonly board: MapBoard;
};

export type FeaturesView = Beside & {
	readonly mode: "features";
	readonly board: FeaturesBoard;
};

type ListView = Beside & {
	readonly mode: "map-list";
	readonly board: ListBoard;
};

export type BoardView = MapView | FeaturesView | ListView;
