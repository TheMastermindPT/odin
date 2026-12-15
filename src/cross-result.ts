// cross-result.ts — the one definition of what a cross model answers and what `odin
// cross` makes of it. The answer schema is what every answer is checked against
// (json-schema-check.ts); the driver schema file (`--json-schema <file>`) adds the
// `fails_at` pattern for scout so the model knows the format while per-option ingest
// rejects only a bad option instead of discarding the whole answer. The data schema is
// the normalised result in `odin cross`'s envelope.
//
//   review answer  { findings: [{ id, title, severity, claim,
//                                 evidence: [{ path, startLine, endLine, quoted[] }] }] }
//   scout answer   { options: [{ n, mechanism, fails_when, fails_at, switch_cost,
//                                grounding }], anchored?, fewer_than_two_reason? }
//   verify answer  { rows: [{ id, tag, justification, evidence? }] }   (claim-verifier)
//   sweep answer   { compounds: [{ id, headline, kind, constituents[], root_cause,
//                                  why_it_compounds, evidence, severity }] }
//                                                           (interaction-sweeper)
//
// The scout's fields are agents/mechanism-scout.md's OPTION row, one field per column.
// Normalised, each carries `{ role, driver, provider, model, rev, schema_version: 1,
// rejected_count }`; each review finding, scout option, verify row and sweep compound
// adds `ingest_status` (`ok` or `rejected-by-ingest`) and, when rejected, `ingest_note`;
// a verify result adds `unanswered`, the input ids no accepted row answers.

import { type JsonSchema, SCHEMA_DIALECT, schema } from "./contract.ts";

export const ROLES = ["review", "scout", "verify", "sweep"] as const;
export type Role = (typeof ROLES)[number];

/** The roles over an architectural review's claims or findings (`--input`/`--store`). */
export const ARCH_ROLES = ["verify", "sweep"] as const;
export type ArchRole = (typeof ARCH_ROLES)[number];

export const isArchRole = (role: Role): role is ArchRole =>
	(ARCH_ROLES as readonly string[]).includes(role);

const SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
const INGEST_STATUSES = ["ok", "rejected-by-ingest"] as const;

/** claim-verifier's five tags (agents/claim-verifier.md). */
export const VERIFY_TAGS = [
	"Verified",
	"Weakened",
	"Falsified",
	"Resolved",
	"Unverifiable",
] as const;
export type VerifyTag = (typeof VERIFY_TAGS)[number];

/** interaction-sweeper's compound kinds (agents/interaction-sweeper.md). */
export const COMPOUND_KINDS = [
	"compounding-remediation",
	"shared-root",
	"hidden-coupling",
	"contradictory-design",
	"masking",
	"distributed-invariant",
] as const;
const COMPOUND_SEVERITIES = ["Low", "Med", "High"] as const;

export type Evidence = {
	readonly path: string;
	readonly startLine: number;
	readonly endLine: number;
	readonly quoted: readonly string[];
};

export type Finding = {
	readonly id: string;
	readonly title: string;
	readonly severity: (typeof SEVERITIES)[number];
	readonly claim: string;
	readonly evidence: readonly Evidence[];
};

export type ScoutOption = {
	readonly n: number;
	readonly mechanism: string;
	readonly fails_when: string;
	readonly fails_at: string;
	readonly switch_cost: string;
	readonly grounding: string;
};

export type VerifyRow = {
	readonly id: string;
	readonly tag: VerifyTag;
	readonly justification: string;
	readonly evidence?: readonly Evidence[];
};

export type Compound = {
	readonly id: string;
	readonly headline: string;
	readonly kind: (typeof COMPOUND_KINDS)[number];
	readonly constituents: readonly string[];
	readonly root_cause: string;
	readonly why_it_compounds: string;
	readonly evidence: readonly Evidence[];
	readonly severity: (typeof COMPOUND_SEVERITIES)[number];
};

export type ReviewAnswer = { readonly findings: readonly Finding[] };
export type ScoutAnswer = {
	readonly options: readonly ScoutOption[];
	readonly anchored?: string;
	readonly fewer_than_two_reason?: string;
};
export type VerifyAnswer = { readonly rows: readonly VerifyRow[] };
export type SweepAnswer = { readonly compounds: readonly Compound[] };

const text = schema.string;

const EVIDENCE = schema.object({
	path: text(),
	startLine: schema.integer(),
	endLine: schema.integer(),
	quoted: schema.array(text()),
});

const FINDING_FIELDS = {
	id: text(),
	title: text(),
	severity: schema.oneOfValues(SEVERITIES),
	claim: text(),
	evidence: schema.array(EVIDENCE),
};

/** The `fails_at` format a scout driver is asked for: `n/a`, `path:line`, or
    `path:start-end` (accepted as its first line). */
const FAILS_AT_PATTERN = "^(n/a|[^:\\r\\n]+:[1-9][0-9]*(-[1-9][0-9]*)?)$";
const FAILS_AT_DESCRIPTION =
	'Where the failure shows: "n/a", or a repository-relative "path:line" (e.g. "src/cart.ts:4"; a line range "path:start-end" is accepted as its first line).';

const OPTION_FIELDS = {
	n: schema.integer(),
	mechanism: text(),
	fails_when: text(),
	fails_at: { ...text(), description: FAILS_AT_DESCRIPTION },
	switch_cost: text(),
	grounding: text(),
};

const OPTION = schema.object(OPTION_FIELDS);

const DRIVER_OPTION = schema.object({
	...OPTION_FIELDS,
	fails_at: { ...OPTION_FIELDS.fails_at, pattern: FAILS_AT_PATTERN },
});

const SCOUT_EXTRAS = { anchored: text(), fewer_than_two_reason: text() };

const ROW_FIELDS = {
	id: text(),
	tag: schema.oneOfValues(VERIFY_TAGS),
	justification: text(),
	evidence: schema.array(EVIDENCE),
};
const ROW_REQUIRED = ["id", "tag", "justification"];

const COMPOUND_FIELDS = {
	id: text(),
	headline: text(),
	kind: schema.oneOfValues(COMPOUND_KINDS),
	constituents: schema.array(text()),
	root_cause: text(),
	why_it_compounds: text(),
	evidence: schema.array(EVIDENCE),
	severity: schema.oneOfValues(COMPOUND_SEVERITIES),
};

const ANSWERS: { readonly [role in Role]: JsonSchema } = {
	review: schema.object({
		findings: schema.array(schema.object(FINDING_FIELDS)),
	}),
	scout: schema.object({ options: schema.array(OPTION), ...SCOUT_EXTRAS }, [
		"options",
	]),
	verify: schema.object({
		rows: schema.array(schema.object(ROW_FIELDS, ROW_REQUIRED)),
	}),
	sweep: schema.object({
		compounds: schema.array(schema.object(COMPOUND_FIELDS)),
	}),
};

const DRIVER_ANSWERS: { readonly [role in Role]: JsonSchema } = {
	...ANSWERS,
	scout: schema.object(
		{ options: schema.array(DRIVER_OPTION), ...SCOUT_EXTRAS },
		["options"],
	),
};

/** The schema a cross model's answer for `role` must match. */
export const answerSchema = (role: Role): JsonSchema => ANSWERS[role];

/** The answer schema as the file a driver is handed. */
export const answerSchemaFile = (role: Role): JsonSchema => ({
	$schema: SCHEMA_DIALECT,
	title: `odin cross ${role} answer (schema 1)`,
	...DRIVER_ANSWERS[role],
});

export const SCHEMA_VERSION = 1;

/** The fields every normalised result opens with; `drivers` names who answered. */
const head = (role: Role, drivers: readonly string[]) => ({
	role: schema.constant(role),
	driver: schema.oneOfValues(drivers),
	provider: text(),
	model: text(),
	rev: text(),
	schema_version: schema.constant(SCHEMA_VERSION),
	rejected_count: schema.integer(),
});

const INGEST_FIELDS = {
	ingest_status: schema.oneOfValues(INGEST_STATUSES),
	ingest_note: text(),
};

/** One answer item as normalised: its fields plus its ingest status. */
const normal = (
	fields: { readonly [name: string]: JsonSchema },
	required: readonly string[] = Object.keys(fields),
): JsonSchema =>
	schema.object({ ...fields, ...INGEST_FIELDS }, [
		...required,
		"ingest_status",
	]);

const ROLE = schema.oneOfValues(ROLES);

/** The patch hits a `secrets.allow` entry accepted (cross-gate.ts): never the text. */
const SUPPRESSED = schema.array(
	schema.object({ source: text(), rule_id: text(), count: schema.integer() }),
);

/** The `data` schema of an ok `odin cross` envelope: a normalised review, scout, verify
    or sweep, a built verify or sweep packet, a cross model that was unavailable, a
    role's answer schema (`odin cross schema`), or a packet, patch or prompt the pre-send
    gate blocked. */
export const crossDataSchema = (drivers: readonly string[]): JsonSchema => {
	const scoutHead = head("scout", drivers);
	const reviewHead = head("review", drivers);
	return schema.oneOf(
		schema.object(
			{
				...reviewHead,
				findings: schema.array(normal(FINDING_FIELDS)),
				suppressed: SUPPRESSED,
			},
			[...Object.keys(reviewHead), "findings"],
		),
		schema.object(
			{
				...scoutHead,
				options: schema.array(normal(OPTION_FIELDS)),
				...SCOUT_EXTRAS,
			},
			[...Object.keys(scoutHead), "options"],
		),
		schema.object({
			...head("verify", drivers),
			rows: schema.array(normal(ROW_FIELDS, ROW_REQUIRED)),
			unanswered: schema.array(text()),
		}),
		schema.object({
			...head("sweep", drivers),
			compounds: schema.array(normal(COMPOUND_FIELDS)),
		}),
		schema.object({
			role: schema.oneOfValues(ARCH_ROLES),
			packet_path: text(),
			packet_bytes: schema.integer(),
			packet_sha256: text(),
			ids: schema.array(text()),
		}),
		schema.object({
			role: ROLE,
			unavailable: text(),
			tried: schema.array(text()),
		}),
		schema.object({ role: ROLE, answer_schema: { type: "object" } }),
		schema.object({ role: ROLE, reason: text(), driver: text() }),
		schema.object(
			{
				role: ROLE,
				blocked: schema.array(
					schema.object(
						{
							file: text(),
							line: schema.integer(),
							rule_id: text(),
							source: text(),
						},
						["file", "line", "rule_id"],
					),
				),
				suppressed: SUPPRESSED,
			},
			["role", "blocked"],
		),
	);
};
