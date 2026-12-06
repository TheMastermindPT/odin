// board-schema.ts — the JSON Schema of `odin board`'s `data`: { mode, board, lines,
// text, path, html } for each of its three views (board-read.ts). The rows are `odin
// status --all`'s (status-schema.ts) with their shareable `name` and their commits, and
// so are the fleet checks;
// the items are the map's (map-schema.ts). `path` is the written `.odin/board.html`
// (null with `--stdout` or `--text`), `html` the page with `--stdout` (else null).

import { type JsonSchema, schema } from "./contract.ts";
import { MAP_ITEM_SCHEMA } from "./map-schema.ts";
import { FEATURES, FLEET, ROW_PROPERTIES } from "./status-schema.ts";

const str = schema.string;
const nullable = (item: JsonSchema) => schema.oneOf(item, schema.null());

const COMMIT = schema.object({ sha: str(), subject: str() });

const ROWS = schema.array(
	schema.object({
		...ROW_PROPERTIES,
		name: str(),
		commits: nullable(schema.array(COMMIT)),
		current_by: nullable(schema.oneOfValues(["branch", "latest-change"])),
		last_stage: nullable(str()),
	}),
);

const DRIFT = schema.oneOf(
	schema.object({ item: str(), status: str(), ref: str(), approval: str() }),
	schema.object({
		item: str(),
		status: str(),
		worktree: str(),
		branch: nullable(str()),
		feature: str(),
	}),
);

const SNAPSHOT = schema.oneOf(
	schema.null(),
	schema.object({ status: schema.constant("missing"), path: str() }),
	schema.object(
		{
			status: schema.constant("present"),
			path: str(),
			fetched_at: str(),
			issues: schema.array(
				schema.object({
					issue: schema.integer(),
					state: str(),
					title: nullable(str()),
					url: nullable(str()),
				}),
			),
		},
		["status", "path", "fetched_at"],
	),
	schema.object({
		status: schema.constant("broken"),
		path: str(),
		reason: str(),
	}),
);

const view = (mode: string, board: JsonSchema): JsonSchema =>
	schema.object({
		mode: schema.constant(mode),
		board,
		lines: schema.array(str()),
		text: nullable(str()),
		path: nullable(str()),
		html: nullable(str()),
	});

const MAP = schema.object({
	map: schema.object({ effort: str(), title: str(), updated: str() }),
	items: schema.array(MAP_ITEM_SCHEMA),
	worktrees: ROWS,
	drift: schema.array(DRIFT),
	snapshot: SNAPSHOT,
	fleet: FLEET,
});

const LIST = schema.object({
	maps: schema.array(
		schema.object({
			effort: str(),
			path: str(),
			title: nullable(str()),
			state: schema.oneOfValues(["acceptable", "uncertain", "broken"]),
		}),
	),
	worktrees: ROWS,
	fleet: FLEET,
});

export const BOARD_DATA_SCHEMA: JsonSchema = schema.oneOf(
	view("map", MAP),
	view(
		"features",
		schema.object({ features: FEATURES, worktrees: ROWS, fleet: FLEET }),
	),
	view("map-list", LIST),
);
