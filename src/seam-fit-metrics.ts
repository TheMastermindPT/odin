// seam-fit-metrics.ts — the spread of a predicted touch set (seam-fit-input.ts):
//   modules  the distinct folders of the entries (`.` for a root file; a folder entry is
//            its own module, a glob the folder it lists);
//   areas    the first two folders of each module (`src` for `src/cli.ts`, `src/a` for
//            `src/a/b/y.ts`), so there are never more areas than modules;
//   ripple   advisory, never a trip: co-change neighbours (packet-impact.ts coChange)
//            likely also touched, outside the predicted set, the tool's own folders
//            (`.odin/`, `.claude/`), the predicted paths' companion tests and their
//            same-stem declaration files (`a.d.ts` beside `a.ts`); unknown with why
//            when there is no history to read;
//   layers   how many layers of a `--layers` map the entries fall in (the longest
//            matching prefix wins), unmatched entries adding one bucket together.
// The thresholds (`.odin/config.json` seam_fit: areas, modules, layers) trip on
// `count > max`; an unknown metric never trips.

import { readFileSync } from "node:fs";
import { posix, resolve } from "node:path";
import {
	matchesGlob,
	type SeamFitThresholds,
} from "../skills/_shared/odin-config.mjs";
import { isToolHome } from "../skills/_shared/source-vocab.mjs";
import { coChange, companionTests, thinHistory } from "./packet-impact.ts";
import type { AbsPath, RepoPath, Rev } from "./packet-types.ts";
import type { Entry } from "./seam-fit-input.ts";

const sorted = (values: Iterable<string>): string[] =>
	[...new Set(values)].sort();

/** The folder an entry belongs to. */
const moduleOf = ({ path, pattern }: Entry): string => {
	if (pattern && path.endsWith("/")) return path.slice(0, -1);
	return posix.dirname(path);
};

/** The first two folders of `module`. */
const areaOf = (module: string): string =>
	module.split("/").slice(0, 2).join("/");

export const modulesOf = (entries: readonly Entry[]): string[] =>
	sorted(entries.map(moduleOf));

export const areasOf = (modules: readonly string[]): string[] =>
	sorted(modules.map(areaOf));

// ---- ripple -------------------------------------------------------------------------

type Unknown = { readonly status: "unknown"; readonly why: string };
type Miss = {
	readonly file: string;
	readonly support: number;
	readonly confidence: number;
	readonly with: string;
};
export type Ripple =
	| { readonly status: "ok"; readonly misses: readonly Miss[] }
	| Unknown;

const HARNESS_HOME = /(^|\/)\.claude(\/|$)/;

type Key = (path: string) => string;

/** True when `file` is one of the predicted entries, or inside a folder or glob one. */
const covers =
	(entries: readonly Entry[], key: Key) =>
	(file: string): boolean =>
		entries.some(({ path, pattern }) => {
			if (!pattern) return key(path) === key(file);
			if (path.endsWith("/")) return key(file).startsWith(key(path));
			return matchesGlob(key(path), key(file));
		});

/** `path` without its extension: `src/a.ts` -> `src/a`. */
const stemPath = (path: string): string => {
	const name = posix.basename(path);
	const dot = name.lastIndexOf(".");
	return dot <= 0 ? path : path.slice(0, path.length - name.length + dot);
};

/** True when `file` is the declaration file (`.d.ts`, `.d.mts`, `.d.cts`) of one of
    `files`, in the same folder. */
const declares =
	(files: readonly string[], key: Key) =>
	(file: string): boolean => {
		const m = /^(.*)\.d\.[mc]?ts$/.exec(key(file));
		return m !== null && files.some((f) => key(stemPath(f)) === m[1]);
	};

export type History = {
	readonly root: AbsPath;
	/** The commit history is read from, or null with why there is none. */
	readonly rev: Rev | null;
	readonly noRev: string;
	readonly caseless: boolean;
};

/** The ripple of `entries` (the file paths of which `files` have history) and its
    diagnostics. */
export const rippleOf = (
	history: History,
	entries: readonly Entry[],
	files: readonly RepoPath[],
): { ripple: Ripple; notes: string[] } => {
	const unknown = (why: string) => ({
		ripple: { status: "unknown", why } as const,
		notes: [`ripple unknown: ${why}`],
	});
	if (history.rev === null) return unknown(history.noRev);
	if (files.length === 0) return unknown("no tracked files with history");
	const result = coChange(history.root, history.rev, files);
	if (!result.available) return unknown(result.why);
	const key: Key = history.caseless ? (p) => p.toLowerCase() : (p) => p;
	const given = entries.filter((e) => !e.pattern).map((e) => e.path);
	const companions = new Set(
		companionTests(
			result.neighbours.map((n) => n.path),
			given,
		).tests,
	);
	const skipped = [
		covers(entries, key),
		declares(given, key),
		(file: string) => companions.has(file),
		isToolHome,
		(file: string) => HARNESS_HOME.test(file),
	];
	const misses = result.neighbours
		.filter((n) => !skipped.some((skip) => skip(n.path)))
		.map((n) => ({
			file: n.path,
			support: n.support,
			confidence: n.confidence,
			with: n.partner,
		}));
	const thin = thinHistory(result);
	return {
		ripple: { status: "ok", misses },
		notes: thin === null ? [] : [thin],
	};
};

// ---- layers -------------------------------------------------------------------------

type Layer = { readonly name: string; readonly paths: readonly string[] };
type Bucket = { readonly name: string; readonly paths: readonly string[] };
export type Layers =
	| {
			readonly status: "ok";
			readonly count: number;
			readonly buckets: readonly Bucket[];
			readonly unlayered: readonly string[];
	  }
	| Unknown;

const isText = (value: unknown): value is string =>
	typeof value === "string" && value.trim() !== "";

const isLayer = (value: unknown): value is Layer => {
	if (typeof value !== "object" || value === null) return false;
	const { name, paths } = value as { name?: unknown; paths?: unknown };
	return (
		isText(name) &&
		Array.isArray(paths) &&
		paths.length > 0 &&
		paths.every(isText)
	);
};

/** The layer map in the file `given` (from `cwd`): `[{ name, paths: [prefix...] }]`;
    throws naming the problem. */
export const readLayers = (given: string, cwd: AbsPath): Layer[] => {
	let text: string;
	try {
		text = readFileSync(resolve(cwd, given), "utf-8");
	} catch (error) {
		const code = (error as { code?: string }).code ?? String(error);
		throw new Error(`cannot read --layers ${given} (${code})`);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		throw new Error(`--layers ${given} is not valid JSON`);
	}
	if (!Array.isArray(parsed))
		throw new Error(`--layers ${given} must be a list of { name, paths }`);
	const bad = parsed.findIndex((layer) => !isLayer(layer));
	if (bad >= 0)
		throw new Error(
			`--layers ${given}: layer ${bad} malformed: need { name: string, paths: [non-empty string, ...] }`,
		);
	return parsed as Layer[];
};

const prefixOf = (path: string) =>
	path
		.replaceAll("\\", "/")
		.replace(/^(?:\.\/)+/, "")
		.replace(/\/+$/, "");

/** The index of the layer whose prefix of `path` is longest (the first on a tie), or -1. */
const layerIndex = (layers: readonly Layer[], path: string): number => {
	let best = -1;
	let length = -1;
	layers.forEach((layer, i) => {
		for (const prefix of layer.paths.map(prefixOf)) {
			const inside = path === prefix || path.startsWith(`${prefix}/`);
			if (inside && prefix.length > length) [best, length] = [i, prefix.length];
		}
	});
	return best;
};

/** Which layer each entry falls in; `count` the layers hit plus one for any unlayered. */
export const layersOf = (
	layers: readonly Layer[] | null,
	entries: readonly Entry[],
): Layers => {
	if (layers === null) return { status: "unknown", why: "no layer map" };
	const hits = layers.map((): string[] => []);
	const unlayered: string[] = [];
	for (const { path } of entries) {
		const i = layerIndex(layers, path.replace(/\/+$/, ""));
		(hits[i] ?? unlayered).push(path);
	}
	const buckets = layers
		.map((layer, i) => ({ name: layer.name, paths: hits[i] ?? [] }))
		.filter((bucket) => bucket.paths.length > 0);
	const count = buckets.length + (unlayered.length > 0 ? 1 : 0);
	return { status: "ok", count, buckets, unlayered };
};

// ---- thresholds and the summary line ---------------------------------------------------

export type Measured = {
	readonly modules: readonly string[];
	readonly areas: readonly string[];
	readonly ripple: Ripple;
	readonly layers: Layers;
};

export type Tripped = {
	readonly metric: "areas" | "modules" | "layers";
	readonly count: number;
	readonly max: number;
};

/** Each spread metric over its threshold (`count > max`); unknown layers never trip,
    and ripple is advisory: it has no threshold. */
export const trippedOf = (
	measured: Measured,
	max: SeamFitThresholds,
): Tripped[] => {
	const { layers } = measured;
	const counts: [Tripped["metric"], number | null, number][] = [
		["areas", measured.areas.length, max.max_areas],
		["modules", measured.modules.length, max.max_modules],
		["layers", layers.status === "ok" ? layers.count : null, max.max_layers],
	];
	return counts.flatMap(([metric, count, limit]) =>
		count !== null && count > limit ? [{ metric, count, max: limit }] : [],
	);
};

const missesText = (ripple: Ripple): string => {
	if (ripple.status !== "ok") return "unknown";
	return ripple.misses.map((m) => m.file).join(", ") || "none";
};

/** `seam-fit: <n> areas, <m> modules, likely also touched: <files|none|unknown>, layers: <k|unknown>`. */
export const summaryLine = (measured: Measured): string =>
	`seam-fit: ${measured.areas.length} areas, ${measured.modules.length} modules, likely also touched: ${missesText(measured.ripple)}, layers: ${measured.layers.status === "ok" ? measured.layers.count : "unknown"}`;
