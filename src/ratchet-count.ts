// ratchet-count.ts: what `odin ratchet` (ratchet.ts) and the Evidence Card's ratchets
// gate (evidence-gates.ts) count and compare, from git only:
//   countRatchets   each `.odin/config.json` ratchet's matches in the blobs committed at
//                   one revision whose path one of its globs matches (scan-git.ts lists,
//                   sizes and reads them, as `odin scan --all` does). A literal counts
//                   each occurrence; `re:<regex>` each match of the regex, line by line.
//                   Nothing is run. A link is never read; a binary blob has no lines; a
//                   blob over MAX_BLOB_BYTES or one git cannot read is named in `unsure`,
//                   so its count is a floor, never a clean number (R1). Up to 10
//                   `file:line` places are kept, never the line's text.
//   parseBaseline   the tracked `.odin/ratchets.json`: `{ id: count }` or `{ id: { count,
//                   raised_by_reason[, raised_from] } }`, each count a whole number
//                   of 0 or more, a reason never holding a newline or other control
//                   character.
//   judge           one ratchet against its baseline: failed above it, not baselined
//                   with no entry, uncertain when a blob could not be counted, can
//                   tighten below it, else passed. A ratchet that could not be counted
//                   at all (`uncounted`, ratchet-rules.ts) is uncertain first.

import { looksBinary } from "../skills/_shared/lane.mjs";
import {
	matchesGlob,
	type PatternRatchetEntry,
} from "../skills/_shared/odin-config.mjs";
import {
	blobSizes,
	type GitRepo,
	MAX_BLOB_BYTES,
	readBlobs,
	type Target,
	treeTargets,
} from "./scan-git.ts";

export const BASELINE_PATH = ".odin/ratchets.json";
const MAX_PLACES = 10;
const REGEX_PREFIX = "re:";

/** A ratchet counted: its count, and `uncounted` null. */
type Counted = { readonly count: number; readonly uncounted: null };

/** A ratchet that could not be counted at all (a rule whose language Odin cannot run,
    ast-grep missing): `count` null, never 0, and `uncounted` saying why. */
type Uncounted = { readonly count: null; readonly uncounted: string };

export type RatchetCount = {
	readonly id: string;
	/** Up to 10 `file:line` places, in path then line order. */
	readonly where: readonly string[];
	/** The paths whose blob could not be counted. */
	readonly unsure: readonly string[];
} & (Counted | Uncounted);

/** How many times `pattern` occurs in one line. */
type LineCounter = (line: string) => number;

const counterOf = (pattern: string): LineCounter => {
	if (pattern.startsWith(REGEX_PREFIX)) {
		const re = new RegExp(pattern.slice(REGEX_PREFIX.length), "g");
		return (line) => [...line.matchAll(re)].length;
	}
	return (line) => line.split(pattern).length - 1;
};

/** One blob's text, or why it cannot be counted (null: binary, no lines). */
type Read = { readonly text: string } | { readonly unsure: true } | null;

/** The text of every non-link target, read once: sized first, so a huge one is
    never loaded. */
const readTexts = (
	repo: GitRepo,
	targets: readonly Target[],
): Map<string, Read> => {
	const sizes = blobSizes(
		repo,
		targets.map((t) => t.oid),
	);
	const fits = targets.flatMap((t) => {
		const size = sizes.get(t.oid);
		return size != null && size <= MAX_BLOB_BYTES ? [{ oid: t.oid, size }] : [];
	});
	const blobs = readBlobs(repo, fits);
	return new Map(
		targets.map((t): [string, Read] => {
			const bytes = blobs.get(t.oid);
			if (bytes == null) return [t.path, { unsure: true }];
			if (looksBinary(bytes)) return [t.path, null];
			return [t.path, { text: bytes.toString("utf-8") }];
		}),
	);
};

const countOne = (
	ratchet: PatternRatchetEntry,
	paths: readonly string[],
	texts: ReadonlyMap<string, Read>,
): RatchetCount => {
	const counter = counterOf(ratchet.pattern);
	let count = 0;
	const where: string[] = [];
	const unsure: string[] = [];
	for (const path of paths) {
		if (!ratchet.paths.some((glob) => matchesGlob(glob, path))) continue;
		const read = texts.get(path);
		if (read == null) continue;
		if ("unsure" in read) {
			unsure.push(path);
			continue;
		}
		read.text.split("\n").forEach((line, i) => {
			const n = counter(line);
			if (n === 0) return;
			count += n;
			if (where.length < MAX_PLACES) where.push(`${path}:${i + 1}`);
		});
	}
	return { id: ratchet.id, count, where, unsure, uncounted: null };
};

/** Each pattern ratchet's count in the blobs committed at `rev` (null: an unborn
    HEAD, no files). Throws when git cannot list or size them. */
export const countRatchets = (
	repo: GitRepo,
	rev: string | null,
	ratchets: readonly PatternRatchetEntry[],
): RatchetCount[] => {
	if (ratchets.length === 0) return [];
	const targets = (rev === null ? [] : treeTargets(repo, rev))
		.filter((t) => !t.link)
		.filter((t) =>
			ratchets.some((r) => r.paths.some((g) => matchesGlob(g, t.path))),
		)
		.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	const texts = readTexts(repo, targets);
	const paths = targets.map((t) => t.path);
	return ratchets.map((ratchet) => countOne(ratchet, paths, texts));
};

/** One baseline entry: its count, and why it was raised when it was, with the count
    it was raised from (absent in an entry written before it was kept). */
export type BaselineEntry = {
	readonly count: number;
	readonly raised_by_reason?: string;
	readonly raised_from?: number;
};

export type Baseline = ReadonlyMap<string, BaselineEntry>;

const isCount = (value: unknown): value is number =>
	Number.isInteger(value) && (value as number) >= 0;

const isObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** True when `text` holds a line break or any other control character, which a raise
    reason never may: it is shown on one card row. */
export const hasControlCharacter = (text: string): boolean =>
	/[\p{Cc}\p{Zl}\p{Zp}]/u.test(text);

const isReason = (value: unknown): value is string =>
	typeof value === "string" &&
	value.trim() !== "" &&
	!hasControlCharacter(value);

/** True for `{ count, raised_by_reason }` or `{ count, raised_by_reason, raised_from }`
    with `raised_from` below the count, and nothing more. */
const isRaised = (
	value: unknown,
): value is {
	count: number;
	raised_by_reason: string;
	raised_from?: number;
} => {
	if (!isObject(value) || !isCount(value.count)) return false;
	if (!isReason(value.raised_by_reason)) return false;
	const keys = Object.keys(value).length;
	if (!("raised_from" in value)) return keys === 2;
	return (
		keys === 3 && isCount(value.raised_from) && value.raised_from < value.count
	);
};

const entryOf = (id: string, value: unknown): BaselineEntry => {
	if (isCount(value)) return { count: value };
	if (isRaised(value)) {
		const { count, raised_by_reason, raised_from } = value;
		return raised_from === undefined
			? { count, raised_by_reason }
			: { count, raised_by_reason, raised_from };
	}
	throw new Error(
		`${BASELINE_PATH}: ${JSON.stringify(id)} ${entryProblem(value)}`,
	);
};

/** Why a baseline entry `value` cannot be used. */
const entryProblem = (value: unknown): string => {
	const reason = isObject(value) ? value.raised_by_reason : undefined;
	return typeof reason === "string" && hasControlCharacter(reason)
		? "raised_by_reason must not hold a newline or other control character"
		: "must be a whole number of 0 or more, or { count, raised_by_reason[, raised_from] }";
};

/** The baseline in `text`; throws naming the problem when it cannot be used. */
export const parseBaseline = (text: string): Baseline => {
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new Error(`${BASELINE_PATH}: not valid JSON`);
	}
	if (!isObject(value))
		throw new Error(`${BASELINE_PATH}: must be a JSON object`);
	return new Map(
		Object.entries(value).map(([id, entry]) => [id, entryOf(id, entry)]),
	);
};

export const RATCHET_STATES = [
	"passed",
	"can tighten",
	"failed",
	"not baselined",
	"uncertain",
] as const;
type RatchetState = (typeof RATCHET_STATES)[number];

export type RatchetRow = RatchetCount & {
	readonly baseline: number | null;
	readonly state: RatchetState;
};

/** One count against the baseline. */
export const judge = (count: RatchetCount, baseline: Baseline): RatchetRow => {
	const known = baseline.get(count.id)?.count ?? null;
	return { ...count, baseline: known, state: stateOf(count, known) };
};

/** The first state whose test holds, in this order. */
const STATE_RULES: readonly (readonly [
	RatchetState,
	(count: RatchetCount & Counted, known: number) => boolean,
])[] = [
	["failed", (count, known) => count.count > known],
	["uncertain", (count) => count.unsure.length > 0],
	["can tighten", (count, known) => count.count < known],
];

const stateOf = (count: RatchetCount, known: number | null): RatchetState => {
	if (count.uncounted !== null) return "uncertain";
	if (known === null) return "not baselined";
	return STATE_RULES.find(([, holds]) => holds(count, known))?.[0] ?? "passed";
};
