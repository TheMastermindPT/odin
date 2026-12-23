// map-file.ts — one Wayfinder effort map (W3c S4a M1): the text of `docs/maps/<effort>.md`
// holds prose and exactly one fenced `odin-map` JSON block, found by fences.mjs
// parseFences (never a regex; prose and other fences are ignored). The block is checked
// under a strict schema with no unknown keys:
//
//   { schema_version: 1, effort, title, updated (ISO), items: [{ id, title,
//     kind: epic|slice|task, status: todo|doing|review|blocked|done, depends_on: [ids],
//     ref?: repo path, issue?: positive integer, owner?: human|lead|worker|null,
//     needs?: { <dep id>: what the item needs from it } }] }
//
// then as a graph: duplicate ids, unknown dependencies, dependency cycles (named, like
// `a -> b -> a`) and duplicate issue numbers are problems. A `done` item that depends on
// one not done is not a problem but a note (the check's `uncertain`), and so is a
// dependency with no reason in `needs` (map-needs.ts). Whether each `ref`
// file is there and inside the repository is map-read.ts's (it needs the file system).
// Pure: text in, the map or its problems out.

import { type Fence, parseFences } from "../skills/_shared/fences.mjs";
import { needsNotes, needsProblems } from "./map-needs.ts";

export const EFFORT_PATTERN = /^[a-z0-9][a-z0-9._-]*$/i;

const KINDS = ["epic", "slice", "task"] as const;
const STATUSES = ["todo", "doing", "review", "blocked", "done"] as const;
const OWNERS = ["human", "lead", "worker"] as const;

export type MapItem = {
	readonly id: string;
	readonly title: string;
	readonly kind: (typeof KINDS)[number];
	readonly status: (typeof STATUSES)[number];
	readonly depends_on: readonly string[];
	readonly ref?: string;
	readonly issue?: number;
	readonly owner?: (typeof OWNERS)[number] | null;
	readonly needs?: { readonly [dep: string]: string };
};

export type EffortMap = {
	readonly schema_version: 1;
	readonly effort: string;
	readonly title: string;
	readonly updated: string;
	readonly items: readonly MapItem[];
};

/** What an item of `items` still waits for: the items it depends on that are not done. A
    done item waits for nothing. The one rule of the advice before a run (run-advice.ts)
    and of the pair check (overlap-map.ts). */
export const openDepsIn = (items: readonly MapItem[]) => {
	const byId = new Map(items.map((item) => [item.id, item]));
	return ({ status, depends_on }: MapItem): readonly MapItem[] =>
		status === "done"
			? []
			: depends_on
					.flatMap((id) => byId.get(id) ?? [])
					.filter((dep) => dep.status !== "done");
};

/** What one map's text holds: the map (null when it is unusable), its problems (any
    makes it broken), its notes (a done item before a not-done one) and the `ref` of
    every item that names one (checked even when the map is broken, so one run reports
    every problem). */
export type MapParse = {
	readonly map: EffortMap | null;
	readonly problems: readonly string[];
	readonly notes: readonly string[];
	readonly refs: readonly { readonly id: string; readonly ref: string }[];
};

const LANG = "odin-map";
const ISO =
	/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** True for an ISO 8601 date or date-time that names a real moment. */
export const isIsoDate = (value: unknown): value is string =>
	typeof value === "string" &&
	ISO.test(value) &&
	!Number.isNaN(Date.parse(value));

type Json = { readonly [key: string]: unknown };

const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

const isText = (value: unknown): value is string =>
	typeof value === "string" && value.trim() !== "";

/** The JSON text of the one `odin-map` block, or why there is none to read. */
const blockOf = (text: string): { json: string } | { problem: string } => {
	const { fences, unterminated } = parseFences(text);
	if (unterminated !== null)
		return {
			problem:
				unterminated.lang === LANG
					? `unterminated ${LANG} block at line ${unterminated.start}`
					: `unterminated fence at line ${unterminated.start}: an ${LANG} block after it cannot be found`,
		};
	const blocks = fences.filter((fence) => fence.lang === LANG);
	const [only] = blocks;
	if (only === undefined) return { problem: `no ${LANG} block` };
	if (blocks.length > 1)
		return {
			problem: `${blocks.length} ${LANG} blocks, expected exactly one`,
		};
	return { json: only.lines.join("\n") };
};

// A map's own marks: the opening line of its block, a misspelt or indented one too, or
// two of its keys, for a block that lost that line or was given another language.
const MAP_FENCE = /^[ \t>\uFEFF]*(?:`{3,}|~{3,}).*\bodin[-_ ]?map\b/im;
const MAP_KEYS = [/"effort"\s*:/, /"depends_on"\s*:/];
const MAP_NAME = /\bodin[-_ ]?map\b/i;
const DATA_LANG = /^(?:json.*)?$/;

/** The opening lines `fence` took in because it was never closed: a page that shows a
    block inside a fence has to use a longer one, or the other mark. */
const takenIn = ({ marker, ticks, lines }: Fence): string[] =>
	lines.filter((line) => line.trim().startsWith(marker.repeat(ticks)));

const tookMap = (fence: Fence): boolean =>
	takenIn(fence).some((line) => MAP_FENCE.test(line));

/** True when `text` means to be a map, broken or not. A closed fence in any other
    language is left out first: a page about maps may show one there. */
export const meansMap = (text: string): boolean => {
	const shown = parseFences(text).fences.filter(
		(fence) =>
			!DATA_LANG.test(fence.lang) &&
			!MAP_NAME.test(fence.info) &&
			!tookMap(fence),
	);
	const rest = outside(text.split(LINE_END), shown);
	return MAP_FENCE.test(rest) || MAP_KEYS.every((key) => key.test(rest));
};

const LINE_END = /\r?\n/;

/** The text of `lines` without those of `fences`, their marks included. */
const outside = (lines: readonly string[], fences: readonly Fence[]): string =>
	lines
		.filter((_, i) => !fences.some((f) => f.start <= i + 1 && i + 1 <= f.end))
		.join("\n");

// The keys of a map or of its items: in JSON or YAML inside a fence, and only as quoted
// JSON keys in the text around it, where a page may name one.
const ITEM_SHAPE =
	/\b(?:depends_on|schema_version)["']?\s*:|\bkind["']?\s*:\s*["']?(?:epic|slice|task)\b/;
const JSON_ITEM_SHAPE =
	/"(?:depends_on|schema_version)"\s*:|"kind"\s*:\s*"(?:epic|slice|task)"/;
const PAGE_LANG = /^(?:markdown|md)$/;
const CUT_MARKS = /(?:^|\n)[ \t]*[`~]{1,2}\s*$/;

/** Why `text`, which Odin does not read as a map, may still be a damaged one that hides
    a dependency; null for any other page. */
export const mapDoubt = (text: string): string | null => {
	if (text.includes("\0"))
		return "it holds NUL characters, as a UTF-16 file does: save it as UTF-8";
	if (text.trim() === "") return "it is empty";
	const { fences, unterminated } = parseFences(text);
	// A closed Markdown fence shows an example, unless it took another block in.
	const real = fences.filter(
		(f) => !PAGE_LANG.test(f.lang) || takenIn(f).length > 0,
	);
	if (
		real.some(({ lines }) => ITEM_SHAPE.test(lines.join("\n"))) ||
		JSON_ITEM_SHAPE.test(outside(text.split(LINE_END), fences))
	)
		return "it holds the keys of a map item";
	return unterminated !== null || CUT_MARKS.test(text)
		? "it ends inside a code block"
		: null;
};

const unknownKeys = (
	value: Json,
	allowed: readonly string[],
	where: string,
): string[] =>
	Object.keys(value)
		.filter((key) => !allowed.includes(key))
		.map((key) => `${where}unknown key ${key}`);

const oneOf = (
	value: unknown,
	allowed: readonly string[],
	what: string,
): string[] =>
	typeof value === "string" && allowed.includes(value)
		? []
		: [`${what} must be one of ${allowed.join(", ")}`];

const TOP_KEYS = ["schema_version", "effort", "title", "updated", "items"];
const ITEM_KEYS = [
	"id",
	"title",
	"kind",
	"status",
	"depends_on",
	"ref",
	"issue",
	"owner",
	"needs",
];

const topProblems = (value: Json, fileEffort: string): string[] => [
	...unknownKeys(value, TOP_KEYS, ""),
	...(value.schema_version === 1 ? [] : ["schema_version must be 1"]),
	...(typeof value.effort === "string" && value.effort === fileEffort
		? []
		: [`effort ${String(value.effort)} is not the file name ${fileEffort}`]),
	...(isText(value.title) ? [] : ["title must be a non-empty string"]),
	...(isIsoDate(value.updated) ? [] : ["updated is not an ISO date"]),
	...(Array.isArray(value.items) ? [] : ["items must be a list"]),
];

const labelOf = (value: unknown, index: number): string =>
	isObject(value) && isText(value.id)
		? `item ${value.id}`
		: `item #${index + 1}`;

const optionalProblems = (value: Json): string[] => [
	...(value.ref === undefined || isText(value.ref)
		? []
		: ["ref must be a non-empty string"]),
	...(value.issue === undefined ||
	(Number.isInteger(value.issue) && (value.issue as number) > 0)
		? []
		: ["issue must be a positive integer"]),
	...(value.owner === undefined || value.owner === null
		? []
		: oneOf(value.owner, OWNERS, "owner").map((p) => `${p} or null`)),
	...needsProblems(value.needs, value.depends_on),
];

const fieldProblems = (value: Json): string[] => [
	...unknownKeys(value, ITEM_KEYS, ""),
	...(isText(value.id) ? [] : ["id must be a non-empty string"]),
	...(isText(value.title) ? [] : ["title must be a non-empty string"]),
	...oneOf(value.kind, KINDS, "kind"),
	...oneOf(value.status, STATUSES, "status"),
	...(Array.isArray(value.depends_on) &&
	value.depends_on.every((id) => typeof id === "string")
		? []
		: ["depends_on must be a list of ids"]),
	...optionalProblems(value),
];

const itemProblems = (value: unknown, index: number): string[] => {
	const label = labelOf(value, index);
	if (!isObject(value)) return [`${label}: must be an object`];
	return fieldProblems(value).map((problem) => `${label}: ${problem}`);
};

/** Each id used by more than one item. */
const duplicateIds = (items: readonly MapItem[]): string[] => {
	const seen = new Set<string>();
	const dups = new Set<string>();
	for (const { id } of items) (seen.has(id) ? dups : seen).add(id);
	return [...dups].map((id) => `duplicate id ${id}`);
};

const duplicateIssues = (items: readonly MapItem[]): string[] => {
	const byIssue = new Map<number, string[]>();
	for (const { id, issue } of items)
		if (issue !== undefined)
			byIssue.set(issue, [...(byIssue.get(issue) ?? []), id]);
	return [...byIssue]
		.filter(([, ids]) => ids.length > 1)
		.map(([issue, ids]) => `issue ${issue} is used by ${ids.join(" and ")}`);
};

const unknownDeps = (items: readonly MapItem[]): string[] => {
	const ids = new Set(items.map((i) => i.id));
	return items.flatMap(({ id, depends_on }) =>
		depends_on
			.filter((dep) => !ids.has(dep))
			.map((dep) => `item ${id}: depends on unknown id ${dep}`),
	);
};

/** Every dependency cycle, each named once from where the walk first met it. */
const cyclesOf = (items: readonly MapItem[]): string[][] => {
	const deps = new Map(items.map((i) => [i.id, i.depends_on]));
	const done = new Set<string>();
	const found = new Map<string, string[]>();
	const walk = (id: string, stack: string[]): void => {
		const at = stack.indexOf(id);
		if (at >= 0) {
			const cycle = [...stack.slice(at), id];
			const key = [...new Set(cycle)].sort().join("\0");
			if (!found.has(key)) found.set(key, cycle);
			return;
		}
		if (done.has(id) || !deps.has(id)) return;
		for (const dep of deps.get(id) ?? []) walk(dep, [...stack, id]);
		done.add(id);
	};
	for (const { id } of items) walk(id, []);
	return [...found.values()];
};

const graphProblems = (items: readonly MapItem[]): string[] => [
	...duplicateIds(items),
	...unknownDeps(items),
	...cyclesOf(items).map((cycle) => `dependency cycle ${cycle.join(" -> ")}`),
	...duplicateIssues(items),
];

/** A done item before one not done: `item b is done but depends on a (todo)`. */
const notesOf = (items: readonly MapItem[]): string[] => {
	const byId = new Map(items.map((i) => [i.id, i]));
	return items
		.filter((i) => i.status === "done")
		.flatMap(({ id, depends_on }) =>
			depends_on.flatMap((dep) => {
				const other = byId.get(dep);
				return other && other.status !== "done"
					? [`item ${id} is done but depends on ${dep} (${other.status})`]
					: [];
			}),
		);
};

const broken = (problems: readonly string[]): MapParse => ({
	map: null,
	problems,
	notes: [],
	refs: [],
});

/** The items with an id and a list of dependency ids: the graph and the refs are read
    over these, so a broken map still reports a cycle or a missing ref alongside its
    shape problems. */
const graphable = (items: readonly unknown[]): MapItem[] =>
	items.filter(
		(v) =>
			isObject(v) &&
			isText(v.id) &&
			Array.isArray(v.depends_on) &&
			v.depends_on.every((id) => typeof id === "string"),
	) as MapItem[];

/** The value of the one `odin-map` block in `text`, or why it cannot be read. */
const blockValue = (text: string): { value: Json } | { problem: string } => {
	const block = blockOf(text);
	if ("problem" in block) return block;
	let value: unknown;
	try {
		value = JSON.parse(block.json);
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return { problem: `${LANG} block is not JSON: ${why}` };
	}
	return isObject(value)
		? { value }
		: { problem: `${LANG} block must be a JSON object` };
};

/** The map in `text`, the map file of effort `fileEffort` (its name without `.md`). */
export const parseMap = (text: string, fileEffort: string): MapParse => {
	const block = blockValue(text);
	if ("problem" in block) return broken([block.problem]);
	const { value } = block;
	const items: readonly unknown[] = Array.isArray(value.items)
		? value.items
		: [];
	const good = graphable(items);
	const problems = [
		...topProblems(value, fileEffort),
		...items.flatMap(itemProblems),
		...graphProblems(good),
	];
	const refs = good.flatMap(({ id, ref }) =>
		isText(ref) ? [{ id, ref }] : [],
	);
	if (problems.length > 0) return { ...broken(problems), refs };
	return {
		map: value as EffortMap,
		problems,
		notes: [...notesOf(good), ...needsNotes(good)],
		refs,
	};
};
