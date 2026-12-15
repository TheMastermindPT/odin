// json-schema-check.ts — a minimal JSON Schema (draft 2020-12) validator: the keywords
// src/contract.ts and cross-result.ts emit (type, const, enum, pattern, description,
// properties, required, additionalProperties: false or a schema every unnamed property is
// checked against, items, oneOf) and nothing else. An unknown keyword is an error, so a
// schema that grows past this subset fails instead of passing unchecked. `odin cross`
// checks the other model's output with it against the role's schema (cross-result.ts);
// the envelope tests check every envelope with it (tests/helpers/json-schema.ts).

import type { JsonSchema } from "./contract.ts";

const KNOWN = new Set([
	"$schema",
	"$id",
	"title",
	"description",
	"type",
	"const",
	"enum",
	"pattern",
	"properties",
	"required",
	"additionalProperties",
	"items",
	"oneOf",
]);

const typeOf = (value: unknown): string => {
	if (value === null) return "null";
	if (Array.isArray(value)) return "array";
	if (Number.isInteger(value)) return "integer";
	return typeof value;
};

const matchesType = (value: unknown, type: unknown): boolean => {
	const actual = typeOf(value);
	return actual === type || (type === "number" && actual === "integer");
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeOf(value) === "object";

const objectErrors = (
	value: Record<string, unknown>,
	schema: JsonSchema,
	at: string,
): string[] => {
	const properties = (schema.properties ?? {}) as Record<string, JsonSchema>;
	const required = (schema.required ?? []) as string[];
	const errors = required
		.filter((key) => !(key in value))
		.map((key) => `${at}: missing ${key}`);
	const extra = schema.additionalProperties;
	for (const [key, item] of Object.entries(value)) {
		const named = Object.hasOwn(properties, key) ? properties[key] : undefined;
		const sub = named ?? (isRecord(extra) ? (extra as JsonSchema) : undefined);
		if (sub) errors.push(...validate(item, sub, `${at}.${key}`));
		else if (extra === false) errors.push(`${at}: unexpected property ${key}`);
	}
	return errors;
};

const oneOfErrors = (value: unknown, branches: JsonSchema[], at: string) => {
	const passing = branches.filter((b) => validate(value, b, at).length === 0);
	return passing.length === 1
		? []
		: [`${at}: matches ${passing.length} oneOf branches, not 1`];
};

const itemErrors = (value: unknown[], items: JsonSchema, at: string) =>
	value.flatMap((item, i) => validate(item, items, `${at}[${i}]`));

const patternErrors = (
	value: unknown,
	pattern: unknown,
	at: string,
): string[] => {
	if (typeof pattern !== "string") return [`${at}: pattern must be a string`];
	return typeof value === "string" && !new RegExp(pattern).test(value)
		? [`${at}: does not match ${JSON.stringify(pattern)}`]
		: [];
};

type Check = (value: unknown, schema: JsonSchema, at: string) => string[];

/** One check per keyword family, each empty when its keyword is absent. */
const CHECKS: readonly Check[] = [
	(value, schema, at) =>
		"const" in schema && value !== schema.const
			? [`${at}: expected ${JSON.stringify(schema.const)}`]
			: [],
	(value, schema, at) =>
		"enum" in schema && !(schema.enum as unknown[]).includes(value)
			? [`${at}: not one of ${JSON.stringify(schema.enum)}`]
			: [],
	(value, schema, at) =>
		"pattern" in schema ? patternErrors(value, schema.pattern, at) : [],
	(value, schema, at) =>
		isRecord(value) ? objectErrors(value, schema, at) : [],
	(value, schema, at) =>
		Array.isArray(value) && schema.items
			? itemErrors(value, schema.items as JsonSchema, at)
			: [],
	(value, schema, at) =>
		schema.oneOf ? oneOfErrors(value, schema.oneOf as JsonSchema[], at) : [],
];

/** The errors of `value` against `schema` (empty when it is valid). */
export function validate(
	value: unknown,
	schema: JsonSchema,
	at = "$",
): string[] {
	const unknown = Object.keys(schema).filter((k) => !KNOWN.has(k));
	if (unknown.length) return [`${at}: unsupported keyword ${unknown}`];
	if ("type" in schema && !matchesType(value, schema.type))
		return [`${at}: expected ${schema.type}, got ${typeOf(value)}`];
	return CHECKS.flatMap((check) => check(value, schema, at));
}
