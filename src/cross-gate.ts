// cross-gate.ts — the pre-send gate of `odin cross run`: before any driver is spawned the
// packet, and each driver's prompt, is read line by line with the rules `odin scan` uses
// (secret-rules.mjs): every
// content rule, the ODIN_PRIVATE_TERMS terms and the spike marker included, and the path
// rules on each path the packet cites (backticked, or `path:line`). A hit is
// `{ file, line, rule_id }`: the matched value and the line's text are never kept, so no
// output can echo them. An unreadable ODIN_PRIVATE_TERMS throws (broken), never passes.
//
// The review patch (`diff.patch`) is gated per source file (cross-patch.ts): each hit
// adds `source`, the repository file its line is from, and each `diff --git`, `---` and
// `+++` header's paths go through the path rules too. Added, removed and context lines
// all count, since a removed secret is still sent. Only an `.odin/config.json`
// `secrets.allow` entry suppresses a patch hit, matched on (source, rule_id) with the
// check `odin scan` uses (allowsFinding); a suppressed hit is counted as
// `{ source, rule_id, count }` and never blocks. A source path that itself trips a
// content rule (a token-shaped file name) is shown as `<path withheld: it holds a gate
// hit>`, in `blocked` and in `suppressed`, so no result echoes it; the allow match still
// uses the real path. A built range packet's changed-files lines are gated the same way
// (gateListedPacket): as the paths they list, with `secrets.allow`; its other lines, the
// commit subjects included, with no allow-list.

import {
	allowsFinding,
	type SecretAllowEntry,
} from "../skills/_shared/odin-config.mjs";
import {
	privateTermPattern,
	privateTerms,
} from "../skills/_shared/odin-issue.mjs";
import { lineRuleIds, pathRuleIds } from "../skills/_shared/secret-rules.mjs";
import type { CommandResult } from "./contract.ts";
import { PATCH_NAME } from "./cross-drivers.ts";
import { type PatchLine, patchLines } from "./cross-patch.ts";
import type { Role } from "./cross-result.ts";

export type GateHit = {
	readonly file: string;
	readonly line: number;
	readonly rule_id: string;
	/** The repository file a patch line is from (patch hits only). */
	readonly source?: string;
};

/** The `source` shown for a path that itself trips a content rule. */
const WITHHELD_SOURCE = "<path withheld: it holds a gate hit>";
/** The text shown for a diagnostic value that trips any pre-send gate rule. */
const WITHHELD_VALUE = "<value withheld: it holds a gate hit>";
const SHOWN_VALUE_MAX = 120;

// A cited path: a backticked token without spaces, or a `path:line` word.
const TICKED = /`([^`\s]+)`/g;
const PATH_LINE = /(?:^|[\s(])([\w.@~+/-]+):\d+\b/g;

/** The paths `line` cites, a `:line` suffix dropped, `\` read as `/`. */
const citedPaths = (line: string): string[] =>
	[...line.matchAll(TICKED), ...line.matchAll(PATH_LINE)].map((m) =>
		(m[1] ?? "").replace(/:\d+(?:-\d+)?$/, "").replaceAll("\\", "/"),
	);

/** The rule ids that hit one packet line, each once. */
const lineHits = (line: string, terms: readonly RegExp[]): string[] => [
	...new Set([
		...lineRuleIds(line, terms),
		...citedPaths(line).flatMap(pathRuleIds),
	]),
];

/** What the pre-send gate blocked for `role`: changes-required, nothing was sent. */
export const blockedResult = (
	role: Role,
	what: string,
	blocked: readonly GateHit[],
	suppressed: readonly Suppressed[] = [],
): CommandResult => ({
	status: "ok",
	exitCode: 1,
	verdict: "changes-required",
	summary: `cross ${role}: the ${what} holds ${blocked.length} gate finding(s); nothing was sent`,
	data: {
		role,
		blocked: [...blocked],
		...(suppressed.length ? { suppressed: [...suppressed] } : {}),
	},
});

/** Every gate hit of the packet `text`, shown as `file`. */
export const gatePacket = (file: string, text: string): GateHit[] => {
	const terms = privateTerms().map(privateTermPattern);
	return text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.flatMap((line, i) =>
			lineHits(line, terms).map((rule_id) => ({ file, line: i + 1, rule_id })),
		);
};

/** `value` as a diagnostic may show it: JSON-quoted on one line, at most SHOWN_VALUE_MAX
    chars, or WITHHELD_VALUE when the text or its path trips any pre-send gate rule
    (content rules, ODIN_PRIVATE_TERMS or path rules). */
export const showGatedValue = (value: string): string => {
	const terms = privateTerms().map(privateTermPattern);
	const lines = value.replace(/\r\n/g, "\n").split("\n");
	const pathHit = pathRuleIds(value.trim().replaceAll("\\", "/")).length > 0;
	const hit = pathHit || lines.some((line) => lineHits(line, terms).length > 0);
	if (hit) return WITHHELD_VALUE;
	const oneLine = value.replace(/\r?\n/g, "\\n");
	const shown =
		oneLine.length > SHOWN_VALUE_MAX
			? `${oneLine.slice(0, SHOWN_VALUE_MAX)}...`
			: oneLine;
	return JSON.stringify(shown);
};

/** The hits a `secrets.allow` entry accepted, per (source, rule_id): never the text. */
export type Suppressed = {
	readonly source: string;
	readonly rule_id: string;
	readonly count: number;
};

export type PatchGate = {
	readonly hits: GateHit[];
	readonly suppressed: Suppressed[];
};

/** One rule's hit on one patch line, with the file it counts for (null: none yet). */
type PatchHit = {
	readonly line: number;
	readonly rule_id: string;
	readonly source: string | null;
};

/** The hits of one patch line, each (rule id, source) once: its content and cited
    paths count for the file the line is from, a header path's path rules for that
    path. */
const patchLineHits = (
	{ line, text, source, paths }: PatchLine,
	terms: readonly RegExp[],
): PatchHit[] => {
	const hits = [
		...lineHits(text, terms).map((rule_id) => ({ line, rule_id, source })),
		...paths.flatMap((path) =>
			pathRuleIds(path).map((rule_id) => ({ line, rule_id, source: path })),
		),
	];
	return [
		...new Map(hits.map((h) => [`${h.rule_id}\0${h.source}`, h])).values(),
	];
};

/** True when a `secrets.allow` entry accepts `hit` (allowsFinding, as `odin scan`). */
const accepted = (
	allow: readonly SecretAllowEntry[],
	{ source, rule_id }: PatchHit,
): boolean => source !== null && allowsFinding(allow, source, rule_id);

/** What a result shows for a hit's source path. */
type ShowSource = (source: string) => string;

/** A source path as a result shows it: withheld when the path itself trips a content
    rule (a token-shaped file name), so a blocked or suppressed result never echoes it. */
const sourceShower =
	(terms: readonly RegExp[]): ShowSource =>
	(source) =>
		lineRuleIds(source, terms).length > 0 ? WITHHELD_SOURCE : source;

/** `hits` counted per (source, rule_id), in first-seen order, each source shown. */
const tally = (hits: readonly PatchHit[], show: ShowSource): Suppressed[] => {
	const counts = new Map<string, Suppressed>();
	for (const { source, rule_id } of hits) {
		const key = `${source}\0${rule_id}`;
		const count = (counts.get(key)?.count ?? 0) + 1;
		counts.set(key, { source: show(source ?? ""), rule_id, count });
	}
	return [...counts.values()];
};

/** Every gate hit of `lines`, shown as `file` with the repository file each came from
    as `source`; a hit a `secrets.allow` entry accepts is counted in `suppressed`. */
const gateLines = (
	file: string,
	lines: readonly PatchLine[],
	allow: readonly SecretAllowEntry[],
): PatchGate => {
	const terms = privateTerms().map(privateTermPattern);
	const show = sourceShower(terms);
	const all = lines.flatMap((line) => patchLineHits(line, terms));
	const hits = all
		.filter((hit) => !accepted(allow, hit))
		.map(({ line, rule_id, source }) => ({
			file,
			line,
			rule_id,
			...(source === null ? {} : { source: show(source) }),
		}));
	return {
		hits,
		suppressed: tally(
			all.filter((hit) => accepted(allow, hit)),
			show,
		),
	};
};

/** Every gate hit of the review patch `text` (cross-patch.ts reads it), shown as
    `diff.patch` with the repository file each came from as `source`. Added, removed and
    context lines all count; a hit a `secrets.allow` entry accepts is counted in
    `suppressed` instead. */
export const gatePatch = (
	text: string,
	allow: readonly SecretAllowEntry[],
): PatchGate => gateLines(PATCH_NAME, patchLines(text), allow);

/** The packet lines (1-based) that list repository files, each with its paths. */
export type ListedPaths = ReadonlyMap<number, readonly string[]>;

/** Every gate hit of the packet `text`, shown as `file`. A line in `listed` is gated as
    the paths it lists, the way the patch gate gates a header path: the path rules and
    the content rules on each path's text, with that path as `source`, so a
    `secrets.allow` entry accepts it the same way (counted in `suppressed`). Every other
    line is gated as gatePacket gates it, with no allow-list. */
export const gateListedPacket = (
	file: string,
	text: string,
	listed: ListedPaths,
	allow: readonly SecretAllowEntry[],
): PatchGate => {
	const other = gatePacket(file, text).filter((hit) => !listed.has(hit.line));
	const lines = [...listed].flatMap(([line, paths]) =>
		paths.map((path) => ({ line, text: path, source: path, paths: [path] })),
	);
	const entries = gateLines(file, lines, allow);
	return {
		hits: [...other, ...entries.hits].sort((a, b) => a.line - b.line),
		suppressed: entries.suppressed,
	};
};

/** `a` then `b`, the counts of a (source, rule_id) both hold summed. */
export const mergeSuppressed = (
	a: readonly Suppressed[],
	b: readonly Suppressed[],
): Suppressed[] => {
	const merged = new Map<string, Suppressed>();
	for (const entry of [...a, ...b]) {
		const key = `${entry.source}\0${entry.rule_id}`;
		const count = (merged.get(key)?.count ?? 0) + entry.count;
		merged.set(key, { ...entry, count });
	}
	return [...merged.values()];
};
