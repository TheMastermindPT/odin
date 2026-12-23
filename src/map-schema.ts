// map-schema.ts — the JSON Schema of an effort map item (map-file.ts) as `odin map check`
// and `odin board` print it, and of `odin map`'s and `odin import-map`'s `data`.

import { type JsonSchema, schema } from "./contract.ts";

const str = schema.string;

/** One map item as written: the optional fields absent when the map leaves them out. */
export const MAP_ITEM_SCHEMA: JsonSchema = schema.object(
	{
		id: str(),
		title: str(),
		kind: schema.oneOfValues(["epic", "slice", "task"]),
		status: schema.oneOfValues(["todo", "doing", "review", "blocked", "done"]),
		depends_on: schema.array(str()),
		ref: str(),
		issue: schema.integer(),
		owner: schema.oneOf(
			schema.oneOfValues(["human", "lead", "worker"]),
			schema.null(),
		),
		needs: { type: "object", additionalProperties: str() },
	},
	["id", "title", "kind", "status", "depends_on"],
);

const MAP_CHECK_DATA_SCHEMA: JsonSchema = schema.object({
	maps: schema.array(
		schema.object({
			effort: str(),
			path: str(),
			items: schema.array(MAP_ITEM_SCHEMA),
			state: schema.oneOfValues(["acceptable", "uncertain"]),
		}),
	),
});

const nullable = (item: JsonSchema) => schema.oneOf(item, schema.null());

/** `odin map sync`'s `data` (map-sync.ts). */
const MAP_SYNC_DATA_SCHEMA: JsonSchema = schema.object({
	effort: str(),
	repo: str(),
	snapshot: nullable(str()),
	fetched_at: nullable(str()),
	issues: schema.array(
		schema.object({
			issue: schema.integer(),
			state: str(),
			title: nullable(str()),
			url: nullable(str()),
		}),
	),
});

/** `odin map publish`'s `data` (map-publish.ts). */
const MAP_PUBLISH_DATA_SCHEMA: JsonSchema = schema.object({
	effort: str(),
	repo: str(),
	applied: schema.boolean(),
	create: schema.array(schema.object({ id: str(), title: str(), body: str() })),
	update: schema.array(
		schema.object(
			{
				id: str(),
				issue: schema.integer(),
				title: str(),
				from: str(),
				body: str(),
			},
			["id", "issue", "title", "from"],
		),
	),
	created: schema.array(
		schema.object({
			id: str(),
			issue: schema.integer(),
			reused: schema.boolean(),
		}),
	),
});

const ids = () => schema.array(str());
const pair = (third: string) =>
	schema.object({ item: str(), dep: str(), [third]: str() });

/** `odin map plan`'s `data` (map-plan.ts). */
const MAP_PLAN_DATA_SCHEMA: JsonSchema = schema.object({
	effort: str(),
	path: str(),
	max_features: schema.integer(),
	free_slots: schema.integer(),
	start_now: ids(),
	blocked: ids(),
	waves: schema.array(ids()),
	width: schema.integer(),
	chain: ids(),
	holds_back: nullable(schema.object({ id: str(), waiting: schema.integer() })),
	implied: schema.array(pair("via")),
	unsure: schema.array(pair("reason")),
});

/** `odin map`'s `data`, by subcommand: check, plan, sync or publish. */
export const MAP_DATA_SCHEMA: JsonSchema = schema.oneOf(
	MAP_CHECK_DATA_SCHEMA,
	MAP_PLAN_DATA_SCHEMA,
	MAP_SYNC_DATA_SCHEMA,
	MAP_PUBLISH_DATA_SCHEMA,
);

/** `odin import-map`'s `data` (import-map.ts): the map written (path null when
    nothing was). */
export const IMPORT_MAP_DATA_SCHEMA: JsonSchema = schema.object({
	effort: str(),
	repo: str(),
	path: nullable(str()),
	items: schema.array(MAP_ITEM_SCHEMA),
});
