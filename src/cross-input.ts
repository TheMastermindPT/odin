// cross-input.ts — what `odin cross packet|run|ingest --role verify|sweep` is about: an
// architectural review's claims (verify) or findings (sweep), from exactly one of
//
//   --input <file.json>    verify: { target?, claims: [{ id, lens?, severity?, claim?,
//                                     title?, what?, why?, resolved_by?, evidence }] }
//                          sweep:  { target?, layers?: [{ n, name, files? }],
//                                    findings: [{ id, lens, severity?, title?, what?,
//                                                 why?, evidence }],
//                                    co_change?: [{ a, b, support?, conf? }] }
//   --store <review.json>  the review store's findings (store.mjs), read as the shape
//                          above: id, lens, severity, title, what, why and evidence
//
// each evidence entry `{ path, startLine, endLine?, quoted[] }` (no endLine, or null: the
// start line). `--ids a,b` keeps those items only, in the input's order.
//
// Broken (throws): neither or both of --input and --store, a file that cannot be read
// or is no JSON, an input that misses its shape or a store with no findings list, a
// duplicate id, an --ids entry the input lacks, nothing left to send, or a target,
// layer file, co-change file or evidence path that escapes the repository.

import { readFileSync } from "node:fs";
import { foundPath } from "../skills/_shared/main-checkout.mjs";
import { realArg } from "../skills/_shared/real-path.mjs";
import { type JsonSchema, schema, UsageError } from "./contract.ts";
import { cleanPath, requireInside } from "./cross-ground.ts";
import type { ArchRole, Evidence } from "./cross-result.ts";
import { validate } from "./json-schema-check.ts";
import type { AbsPath } from "./packet-types.ts";

/** A claim to verify, or a finding to sweep: one input item. */
export type ArchItem = {
	readonly id: string;
	readonly lens?: string;
	readonly severity?: string;
	readonly claim?: string;
	readonly title?: string;
	readonly what?: string;
	readonly why?: string;
	readonly resolved_by?: string;
	readonly evidence: readonly Evidence[];
};

export type ArchLayer = {
	readonly n: number | string;
	readonly name: string;
	readonly files?: readonly string[];
};

export type CoChange = {
	readonly a: string;
	readonly b: string;
	readonly support?: number;
	readonly conf?: number;
};

export type ArchInput = {
	readonly role: ArchRole;
	readonly target?: string;
	readonly items: readonly ArchItem[];
	readonly layers?: readonly ArchLayer[];
	readonly co_change?: readonly CoChange[];
};

export type ArchSource = {
	readonly input?: string;
	readonly store?: string;
	readonly ids?: string;
};

const text = schema.string;

const INPUT_EVIDENCE = schema.object(
	{
		path: text(),
		startLine: schema.integer(),
		endLine: schema.oneOf(schema.integer(), schema.null()),
		quoted: schema.array(text()),
	},
	["path", "startLine", "quoted"],
);

const PROSE = { title: text(), what: text(), why: text() };

const CLAIM = schema.object(
	{
		id: text(),
		lens: text(),
		severity: text(),
		claim: text(),
		...PROSE,
		resolved_by: text(),
		evidence: schema.array(INPUT_EVIDENCE),
	},
	["id", "evidence"],
);

const FINDING = schema.object(
	{
		id: text(),
		lens: text(),
		severity: text(),
		...PROSE,
		evidence: schema.array(INPUT_EVIDENCE),
	},
	["id", "lens", "evidence"],
);

const LAYER = schema.object(
	{
		n: schema.oneOf(schema.number(), text()),
		name: text(),
		files: schema.array(text()),
	},
	["n", "name"],
);

const CO_CHANGE = schema.object(
	{ a: text(), b: text(), support: schema.number(), conf: schema.number() },
	["a", "b"],
);

const INPUT_SCHEMAS: { readonly [role in ArchRole]: JsonSchema } = {
	verify: schema.object({ target: text(), claims: schema.array(CLAIM) }, [
		"claims",
	]),
	sweep: schema.object(
		{
			target: text(),
			layers: schema.array(LAYER),
			findings: schema.array(FINDING),
			co_change: schema.array(CO_CHANGE),
		},
		["findings"],
	),
};

/** What each role calls its items, in the input file and in messages. */
const ITEMS: { readonly [role in ArchRole]: "claims" | "findings" } = {
	verify: "claims",
	sweep: "findings",
};

/** The text of the file `given` (from `cwd`); throws when it cannot be read. */
export const readGiven = (
	given: string,
	cwd: AbsPath,
	what: string,
): string => {
	try {
		return readFileSync(realArg(foundPath(given, cwd), cwd), "utf-8");
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code ?? String(error);
		throw new Error(`${what} cannot be read: ${given} (${code})`);
	}
};

/** The JSON value of the file `given`; throws when it cannot be read or parsed. */
const readJson = (given: string, cwd: AbsPath, what: string): unknown => {
	const raw = readGiven(given, cwd, what);
	try {
		return JSON.parse(raw);
	} catch {
		throw new Error(`${what} is not valid JSON: ${given}`);
	}
};

type RawEvidence = Omit<Evidence, "endLine"> & {
	readonly endLine?: number | null;
};
type RawItem = Omit<ArchItem, "evidence"> & {
	readonly evidence: readonly RawEvidence[];
};

/** `ev` with its path cleaned and a missing end line read as its start line. */
const evidenceOf = (ev: RawEvidence): Evidence => ({
	path: cleanPath(ev.path),
	startLine: ev.startLine,
	endLine: ev.endLine ?? ev.startLine,
	quoted: [...ev.quoted],
});

const itemOf = (raw: RawItem): ArchItem => ({
	...raw,
	evidence: raw.evidence.map(evidenceOf),
});

/** The input `--input` names, checked against the role's shape. */
const fromInput = (role: ArchRole, given: string, cwd: AbsPath): ArchInput => {
	const value = readJson(given, cwd, "--input");
	const errors = validate(value, INPUT_SCHEMAS[role]);
	if (errors.length)
		throw new Error(
			`--input does not match the ${role} input shape: ${errors.slice(0, 3).join("; ")}`,
		);
	const raw = value as {
		readonly target?: string;
		readonly layers?: readonly ArchLayer[];
		readonly co_change?: readonly CoChange[];
	} & { readonly [items: string]: unknown };
	const items = (raw[ITEMS[role]] as readonly RawItem[]).map(itemOf);
	const { target, layers, co_change } = raw;
	return { role, target, items, layers, co_change };
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const optionalText = (value: unknown): string | undefined =>
	typeof value === "string" ? value : undefined;

/** Why store finding `finding` (at `index`) cannot be an input item, or null. A
    store file is read as given, so a corrupt one must break here, never turn a
    missing id into "undefined" or malformed evidence into no evidence. */
const storeFindingProblem = (
	finding: Record<string, unknown>,
	index: number,
): string | null => {
	const { id, evidence } = finding;
	if (typeof id !== "string" || id.trim() === "")
		return `finding ${index + 1} has no id`;
	if (!Array.isArray(evidence)) return `finding ${id} has no evidence list`;
	const errors = validate(evidence, schema.array(INPUT_EVIDENCE));
	return errors.length
		? `finding ${id} has malformed evidence: ${errors.slice(0, 3).join("; ")}`
		: null;
};

/** One store finding as an input item; storeFindingProblem has passed it. */
const storeItem = (finding: Record<string, unknown>): ArchItem =>
	itemOf({
		id: finding.id as string,
		lens: optionalText(finding.lens),
		severity: optionalText(finding.severity),
		title: optionalText(finding.title),
		what: optionalText(finding.what),
		why: optionalText(finding.why),
		evidence: finding.evidence as RawEvidence[],
	});

/** The findings of the review store `--store` names. */
const fromStore = (role: ArchRole, given: string, cwd: AbsPath): ArchInput => {
	const store = readJson(given, cwd, "--store");
	if (!isRecord(store) || !Array.isArray(store.findings))
		throw new Error(
			`--store is not a review store (no findings list): ${given}`,
		);
	const findings = store.findings.filter(isRecord);
	if (findings.length !== store.findings.length)
		throw new Error(`--store holds a finding that is not an object: ${given}`);
	const problem = findings.map(storeFindingProblem).find((p) => p !== null);
	if (problem) throw new Error(`--store ${given}: ${problem}`);
	return {
		role,
		target: optionalText(store.target),
		items: findings.map(storeItem),
	};
};

/** Throws on a duplicate id among `items`. */
const requireUniqueIds = (items: readonly ArchItem[]): void => {
	const seen = new Set<string>();
	for (const { id } of items) {
		if (seen.has(id)) throw new Error(`duplicate id in the input: ${id}`);
		seen.add(id);
	}
};

/** `items` cut to the comma-separated `ids`, in input order; throws on an unknown id. */
const pickIds = (
	items: readonly ArchItem[],
	ids: string | undefined,
): readonly ArchItem[] => {
	if (ids === undefined) return items;
	const wanted = ids
		.split(",")
		.map((id) => id.trim())
		.filter(Boolean);
	const have = new Set(items.map((item) => item.id));
	const unknown = wanted.filter((id) => !have.has(id));
	if (unknown.length)
		throw new Error(`--ids names an id the input lacks: ${unknown.join(", ")}`);
	return items.filter((item) => wanted.includes(item.id));
};

/** Throws for any path the input would send that leaves the repository. */
const requirePathsInside = (input: ArchInput): void => {
	if (input.target !== undefined) requireInside(input.target, "target");
	for (const layer of input.layers ?? [])
		for (const file of layer.files ?? [])
			requireInside(file, `layer ${layer.n} file`);
	for (const pair of input.co_change ?? []) {
		requireInside(pair.a, "co_change file");
		requireInside(pair.b, "co_change file");
	}
	for (const item of input.items)
		for (const ev of item.evidence)
			requireInside(ev.path, `${item.id} evidence path`);
};

/** The claims or findings of `source` for `role`; throws when the call or input is
    broken. */
export const loadArchInput = (
	role: ArchRole,
	source: ArchSource,
	cwd: AbsPath,
): ArchInput => {
	if ((source.input === undefined) === (source.store === undefined))
		throw new UsageError(
			`cross ${role} needs exactly one of --input and --store`,
		);
	const loaded =
		source.input !== undefined
			? fromInput(role, source.input, cwd)
			: fromStore(role, source.store ?? "", cwd);
	requireUniqueIds(loaded.items);
	const items = pickIds(loaded.items, source.ids);
	if (items.length === 0)
		throw new Error(`cross ${role}: no ${ITEMS[role]} to send`);
	const input = { ...loaded, items };
	requirePathsInside(input);
	return input;
};
