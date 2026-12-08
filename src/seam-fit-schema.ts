// seam-fit-schema.ts — the JSON Schema of `odin seam-fit`'s ok `data` (contract.ts),
// so `odin seam-fit --schema` and the envelopes cannot drift apart.

import { type JsonSchema, schema } from "./contract.ts";

export const SEAM_FIT_ASK = "Slice 0: prep refactor?";

const strings = schema.array(schema.string());

const unknown = schema.object({
	status: schema.constant("unknown"),
	why: schema.string(),
});

const RIPPLE = schema.oneOf(
	schema.object({
		status: schema.constant("ok"),
		misses: schema.array(
			schema.object({
				file: schema.string(),
				support: schema.integer(),
				confidence: schema.integer(),
				with: schema.string(),
			}),
		),
	}),
	unknown,
);

const LAYERS = schema.oneOf(
	schema.object({
		status: schema.constant("ok"),
		count: schema.integer(),
		buckets: schema.array(
			schema.object({ name: schema.string(), paths: strings }),
		),
		unlayered: strings,
	}),
	unknown,
);

const THRESHOLDS = schema.object({
	max_areas: schema.integer(),
	max_modules: schema.integer(),
	max_layers: schema.integer(),
});

const TRIPPED = schema.object({
	metric: schema.oneOfValues(["areas", "modules", "layers"]),
	count: schema.integer(),
	max: schema.integer(),
});

const PROPERTIES = {
	paths: strings,
	new_paths: strings,
	modules: strings,
	areas: strings,
	test_areas: strings,
	rev: schema.oneOf(schema.string(), schema.null()),
	ripple: RIPPLE,
	layers: LAYERS,
	thresholds: THRESHOLDS,
	tripped: schema.array(TRIPPED),
	ask: schema.constant(SEAM_FIT_ASK),
	summary_line: schema.string(),
};

/** `ask` is there only when a threshold tripped. */
export const SEAM_FIT_DATA_SCHEMA: JsonSchema = schema.object(
	PROPERTIES,
	Object.keys(PROPERTIES).filter((key) => key !== "ask"),
);
