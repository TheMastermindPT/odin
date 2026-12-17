// stats-schema.ts — the JSON Schema of `odin stats`'s `data` (stats.ts builds it; the
// envelope around it is contract.ts's). Every section is either ok with its numbers or
// `{ status: "unavailable", reason }`.

import { type JsonSchema, schema } from "./contract.ts";

const UNAVAILABLE = schema.object({
	status: schema.constant("unavailable"),
	reason: schema.string(),
});

/** A section: ok with `properties`, or unavailable with why. */
const section = (properties: { readonly [name: string]: JsonSchema }) =>
	schema.oneOf(
		schema.object({ status: schema.constant("ok"), ...properties }),
		UNAVAILABLE,
	);

const nullable = (item: JsonSchema) => schema.oneOf(item, schema.null());
const int = schema.integer;
const minutes = schema.number;

// A stage that ends before it starts (clock skew) has `minutes: null` and `skewed: true`.
const STAGE = schema.object(
	{
		stage: schema.string(),
		started: schema.string(),
		minutes: nullable(minutes()),
		skewed: schema.boolean(),
	},
	["stage", "started", "minutes"],
);

const BRANCH = schema.object({
	branch: schema.string(),
	first: schema.string(),
	last: schema.string(),
	cycle_minutes: minutes(),
	stages: schema.array(STAGE),
	waiting: schema.object({
		asks: int(),
		timed_asks: int(),
		asks_without_time: int(),
		minutes: nullable(minutes()),
	}),
});

const AGENT_RUNS = schema.object({
	agent: schema.string(),
	runs: int(),
	median_minutes: minutes(),
	max_minutes: minutes(),
});

const AGENT_BRIEFS = schema.object({
	agent: schema.string(),
	briefs: int(),
	median_bytes: int(),
	max_bytes: int(),
});

const SOURCE = schema.object(
	{
		source: schema.string(),
		findings: int(),
		acted: int(),
		not_acted: int(),
		deferred: int(),
		pending: int(),
		unknown: int(),
		yield: schema.string(),
		unique_catches: int(),
	},
	[
		"source",
		"findings",
		"acted",
		"not_acted",
		"deferred",
		"pending",
		"unknown",
		"yield",
	],
);

export const STATS_DATA_SCHEMA = schema.object({
	log: schema.string(),
	log_files: schema.array(schema.string()),
	review_root: schema.string(),
	scope: schema.object({
		since: nullable(schema.string()),
		branch: nullable(schema.string()),
	}),
	malformed_lines: int(),
	undated_records: int(),
	cycles: section({ branches: schema.array(BRANCH) }),
	agents: section({
		agents: schema.array(AGENT_RUNS),
		unfinished: int(),
		finishes_without_start: int(),
		skewed: int(),
	}),
	briefs: section({
		agents: schema.array(AGENT_BRIEFS),
		briefs_without_size: int(),
	}),
	review_yield: section({
		files: int(),
		complete: schema.boolean(),
		unreadable: schema.array(schema.string()),
		sources: schema.array(SOURCE),
	}),
	review_escapes: section({
		complete: schema.boolean(),
		unreadable: schema.array(schema.string()),
		verifier_skipped: int(),
		fix_packets: int(),
		fix_packet_ratio: nullable(schema.number()),
		features: schema.array(
			schema.object({
				feature: schema.string(),
				critical: int(),
				important: int(),
			}),
		),
		escapes: schema.array(
			schema.object({
				feature: schema.string(),
				slice: schema.string(),
				reduced: schema.oneOfValues(["verifier-skipped", "fix-packet"]),
				path: schema.string(),
				severity: schema.oneOfValues(["critical", "important"]),
				source: schema.string(),
			}),
		),
	}),
	mechanism_scout: schema.object({
		runs: section({
			runs: int(),
			total_minutes: minutes(),
			median_minutes: minutes(),
			max_minutes: minutes(),
		}),
		triage: section({
			complete: schema.boolean(),
			mechanism: int(),
			patch: int(),
			mechanism_percent: int(),
		}),
	}),
});
