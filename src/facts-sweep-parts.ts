// facts-sweep-parts.ts: the schema and text pieces the Python (facts-sweep.ts) and the
// JS/TS (facts-sweep-js.ts) sweeps share.
//
// Importable: count, nullable, REASON, DISAGREEMENTS, BROKEN, UNREADABLE, plural,
// reasonLine, brokenLine, disagreementLine, section.

import type {
	BrokenFile,
	Disagreement,
	Placement,
	Reason,
} from "../skills/_shared/facts/sweep.d.mts";
import { type JsonSchema, schema } from "./contract.ts";

export const count = schema.integer;
export const nullable = (of: JsonSchema): JsonSchema =>
	schema.oneOf(of, schema.null());

const PLACEMENT = schema.oneOf(
	schema.object({ found: { const: false } }),
	schema.object({
		found: { const: true },
		lines: schema.array(count()),
		skipped: schema.oneOf(
			schema.boolean(),
			schema.oneOfValues(["conditional", "unconditional"]),
		),
	}),
);

export const REASON = schema.object({
	path: schema.string(),
	test: nullable(schema.string()),
	why: schema.string(),
});

export const DISAGREEMENTS = schema.array(
	schema.object({
		path: schema.string(),
		test: schema.string(),
		differs: schema.oneOfValues([
			"range",
			"skip state",
			"range and skip state",
			"missing in scanner",
			"missing in ast",
		]),
		scanner: PLACEMENT,
		ast: PLACEMENT,
	}),
);

export const BROKEN = schema.array(
	schema.object({
		path: schema.string(),
		tests: count(),
		why: schema.string(),
	}),
);

export const UNREADABLE = schema.array(
	schema.object({ path: schema.string(), why: schema.string() }),
);

export const plural = (n: number, word: string): string =>
	`${n} ${word}${n === 1 ? "" : "s"}`;

const placementText = (p: Placement): string => {
	if (!p.found) return "not found";
	const skip = p.skipped === false ? "not skipped" : `skipped (${p.skipped})`;
	return `lines ${p.lines[0]}-${p.lines[1]}, ${skip}`;
};

export const disagreementLine = (d: Disagreement): string =>
	`  ${d.path}::${d.test}  ${d.differs}  scanner: ${placementText(d.scanner)}  ast: ${placementText(d.ast)}`;

export const reasonLine = (r: Omit<Reason, "test"> & Partial<Reason>): string =>
	`  ${r.path}${r.test ? `::${r.test}` : ""}  ${r.why}`;

export const brokenLine = (b: BrokenFile): string =>
	`  ${b.path} (${plural(b.tests, "test")})  ${b.why}`;

/** A titled section of `items`, or nothing when there are none. */
export const section = (title: string, items: readonly string[]): string[] =>
	items.length ? ["", `${title} (${items.length}):`, ...items] : [];
