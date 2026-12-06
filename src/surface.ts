// surface.ts: `odin surface --base <rev> --head <rev>`: the public surface a range
// changes, as a judging command, read from git only (no module is run or imported).
//
// The range is the one `odin evidence` reads (evidence-range.ts): `mergeBase..head`.
// Its changed JS/TS and Python modules (tests, tool config files such as
// `tailwind.config.js`, and lane-excluded paths left out; a rename is a removal and an
// addition), and the untouched modules that crossed between internal and not internal
// (through a manifest or `__init__.py` alone), each list the names they export at both
// ends (surface-names.ts): `{ path, added, removed, kept, guessed?, exposure }`. Each
// end is read by the module's exposure there: an end where it is internal has no
// public names, so a module that became internal lost them all and one that stopped
// being internal gained them all. A row internal at both ends carries no counts: its
// added and removed are empty and its kept is 0. `guessed` when a side's names could not
// all be read (a dynamic or mutated Python `__all__`, a star import, CommonJS, an
// unreadable JS binding or an unterminated literal). `exposure` (surface-entry.ts) is
// the wider of the two ends': public for an entry point or a module re-exported from
// one; internal only for one no entry point reaches under an `exports` map, or a
// `_`-prefixed Python submodule; possibly public otherwise (R1): a deep import reaches
// it, or its entry points are unknown. A read module whose manifest is broken
// (unreadable, invalid, or under an `exports` map naming a code entry point no tracked
// file is) has the why in `broken`, which the Evidence Card reads as an unseen surface;
// a missing `main` or `types` with no `exports` map is only a note, in `missing`.
//
//   data.entry         known, or unknown when a read module's entry points are
//                      unknown or no entry point was found at either end
//   data.entry_points  the entry points found at either end
//   data.modules       one row per changed module, and per untouched module that
//                      crossed between internal and not internal
//
// Verdict: uncertain when a public or possibly public module lost a name or was
// guessed, or a read module's entry points are unknown (the summary names each);
// acceptable otherwise. It never fails a build alone: exit 0 either way. The Evidence Card's danger reads the same rows
// (evidence-danger.ts), never parsing again.

import { posix } from "node:path";
import { isLaneExcluded } from "../skills/_shared/lane.mjs";
import {
	extOf,
	isTest,
	isToolConfig,
	JS_CODE_EXTS,
} from "../skills/_shared/source-vocab.mjs";
import { type Command, type CommandResult, schema } from "./contract.ts";
import { rangeOfCall } from "./evidence-range.ts";
import { changedPaths, textAt } from "./git-rev.ts";
import { trackedFiles } from "./packet-impact.ts";
import type { AbsPath, RepoPath, Rev } from "./packet-types.ts";
import {
	type EntryMap,
	type Exposed,
	type Exposure,
	entryMapAt,
	isPython,
} from "./surface-entry.ts";
import { jsExports } from "./surface-names.ts";
import { pyExports } from "./surface-python.ts";

const USAGE = "odin surface --base <rev> --head <rev>";

export type SurfaceModule = {
	readonly path: string;
	readonly added: readonly string[];
	readonly removed: readonly string[];
	readonly kept: number;
	readonly guessed?: true;
	readonly exposure: Exposure;
};

export type Surface = {
	readonly entry: "known" | "unknown";
	readonly entry_points: readonly string[];
	readonly modules: readonly SurfaceModule[];
	/** Why each possibly public module is so. */
	readonly notes: readonly string[];
	/** Why a read module (changed, or crossed between internal and not internal)
	    could not be placed, at either end: its manifest is broken (unreadable,
	    invalid, not an object, or naming a code entry point no tracked file is). */
	readonly broken: readonly string[];
	/** Notes on a read module's package with no `exports` map whose `main` or `types`
	    maps to no tracked file (a deep import still places the module). */
	readonly missing: readonly string[];
	/** The read modules whose entry points are unknown or broken (a deep import
	    alone is placed: its package's entry points are known). */
	readonly unplaced: readonly RepoPath[];
};

const isModule = (path: RepoPath): boolean =>
	(isPython(path) || JS_CODE_EXTS.includes(extOf(path))) &&
	!isTest(path) &&
	!isToolConfig(path) &&
	!isLaneExcluded(path);

type Side = { readonly names: readonly string[]; readonly guessed: boolean };

/** The module's names at one end, or null when it is not tracked there. */
const sideAt = (end: End, path: RepoPath): Side | null => {
	if (!end.tracked.has(path)) return null;
	const text = textAt({ root: end.at.root, rev: end.at.rev, path });
	return isPython(path)
		? pyExports(text, { barrel: posix.basename(path) === "__init__.py" })
		: jsExports(text);
};

const RANK: { readonly [e in Exposure]: number } = {
	internal: 0,
	"possibly public": 1,
	public: 2,
};

/** The wider of the two ends' exposures. */
const widest = (a: Exposed, b: Exposed): Exposed =>
	RANK[b.exposure] > RANK[a.exposure] ? b : a;

const rowOf = (
	path: RepoPath,
	before: Side | null,
	after: Side | null,
	exposure: Exposure,
): SurfaceModule => {
	const old = new Set(before?.names ?? []);
	const now = new Set(after?.names ?? []);
	const guessed = before?.guessed === true || after?.guessed === true;
	return {
		path,
		added: [...now].filter((n) => !old.has(n)),
		removed: [...old].filter((n) => !now.has(n)),
		kept: [...now].filter((n) => old.has(n)).length,
		...(guessed ? { guessed: true as const } : {}),
		exposure,
	};
};

/** One end of the range: the revision, its entry map and its tracked files. */
type End = {
	readonly at: { readonly root: AbsPath; readonly rev: Rev };
	readonly map: EntryMap;
	readonly tracked: ReadonlySet<RepoPath>;
};

const endAt = (root: AbsPath, rev: Rev): End => ({
	at: { root, rev },
	map: entryMapAt(root, rev),
	tracked: new Set(trackedFiles(root, rev)),
});

/** One module read at both ends: its row, and its exposure at each end. */
type Read = {
	readonly row: SurfaceModule;
	readonly exposed: readonly Exposed[];
	readonly widest: Exposed;
};

/** The module at `path` read at both ends, each side by its exposure there: an end
    where it is internal has no public names, so a module that became internal lost
    them all and one that stopped being internal gained them all. */
const readModule = (ends: readonly [End, End], path: RepoPath): Read => {
	const exposed = ends.map((end) => end.map.exposureOf(path));
	const [before, after] = ends.map((end, i) =>
		exposed[i]?.exposure === "internal" ? null : sideAt(end, path),
	);
	const wide = exposed.reduce(widest);
	return {
		row: rowOf(path, before ?? null, after ?? null, wide.exposure),
		exposed,
		widest: wide,
	};
};

/** Why a read's module is possibly public, or null when it is not. */
const doubtOf = (read: Read) =>
	read.widest.exposure === "possibly public" ? read.widest : null;

const isInternal = (end: End, path: RepoPath): boolean =>
	end.map.exposureOf(path).exposure === "internal";

/** The modules, unless changed, that crossed between internal and not internal. */
const movedPaths = (
	ends: readonly [End, End],
	changed: ReadonlySet<RepoPath>,
): RepoPath[] => {
	const [from, to] = ends;
	return [...new Set([...from.tracked, ...to.tracked])]
		.filter((path) => isModule(path) && !changed.has(path))
		.filter((path) => isInternal(from, path) !== isInternal(to, path))
		.sort();
};

/** What `pick` finds at either end of each read whose module is possibly public
    there, without repeats. */
const fromEnds = (
	reads: readonly Read[],
	pick: (
		e: Extract<Exposed, { exposure: "possibly public" }>,
	) => string | undefined,
): string[] => [
	...new Set(
		reads.flatMap((read) =>
			read.exposed.flatMap((e) =>
				e.exposure === "possibly public" ? (pick(e) ?? []) : [],
			),
		),
	),
];

/** The public surface `from..to` changes in the repository at `root`. */
export const surfaceOf = (root: AbsPath, from: Rev, to: Rev): Surface => {
	const ends = [endAt(root, from), endAt(root, to)] as const;
	const changed = new Set(changedPaths(root, { from, to }).filter(isModule));
	const reads = [...changed, ...movedPaths(ends, changed)].map((path) =>
		readModule(ends, path),
	);
	const broken = fromEnds(reads, (e) =>
		e.doubt === "entry broken" ? e.why : undefined,
	);
	const missing = fromEnds(reads, (e) => e.missing);
	const unplaced = reads
		.filter((read) => {
			const doubt = doubtOf(read);
			return doubt !== null && doubt.doubt !== "deep import";
		})
		.map((read) => read.row.path);
	const notes = reads.flatMap((read) => doubtOf(read)?.why ?? []);
	const entry_points = [
		...new Set(ends.flatMap((end) => end.map.points)),
	].sort();
	return {
		entry:
			entry_points.length === 0 || unplaced.length > 0 ? "unknown" : "known",
		entry_points,
		modules: reads.map((read) => read.row),
		notes: [...new Set([...notes, ...missing])],
		broken,
		missing,
		unplaced,
	};
};

const isExposed = (m: SurfaceModule): boolean => m.exposure !== "internal";

/** What keeps the surface from being clean, one phrase each; empty when it is. */
const doubtsOf = (found: Surface): string[] => {
	const exposed = found.modules.filter(isExposed);
	const removed = exposed
		.filter((m) => m.removed.length > 0)
		.map((m) => `${m.path}: ${m.removed.join(", ")}`);
	const guessed = exposed.filter((m) => m.guessed).map((m) => m.path);
	const unplaced = found.unplaced.length;
	return [
		...(removed.length > 0
			? [`public names removed: ${removed.join("; ")}`]
			: []),
		...(guessed.length > 0 ? [`names guessed in ${guessed.join(", ")}`] : []),
		...(unplaced > 0
			? [`${unplaced} module(s) possibly public (entry points unknown)`]
			: []),
	];
};

const STRINGS = schema.array(schema.string());

const DATA_SCHEMA = schema.object({
	base: schema.string(),
	head: schema.string(),
	merge_base: schema.string(),
	entry: schema.oneOfValues(["known", "unknown"]),
	entry_points: STRINGS,
	modules: schema.array(
		schema.object(
			{
				path: schema.string(),
				added: STRINGS,
				removed: STRINGS,
				kept: schema.integer(),
				guessed: { const: true },
				exposure: schema.oneOfValues(["public", "internal", "possibly public"]),
			},
			["path", "added", "removed", "kept", "exposure"],
		),
	),
});

const run = (args: readonly string[], cwd: AbsPath): CommandResult => {
	const range = rangeOfCall(args, cwd);
	const found = surfaceOf(range.root, range.mergeBase, range.head);
	const doubts = doubtsOf(found);
	const count = `${found.modules.length} changed module(s)`;
	return {
		status: "ok",
		exitCode: 0,
		verdict: doubts.length > 0 ? "uncertain" : "acceptable",
		summary:
			doubts.length > 0
				? `surface: ${count}; ${doubts.join("; ")}`
				: `surface: ${count}, no public name removed`,
		data: {
			base: range.base,
			head: range.head,
			merge_base: range.mergeBase,
			entry: found.entry,
			entry_points: found.entry_points,
			modules: found.modules,
		},
		diagnostics: found.notes,
	};
};

export const surfaceCommand: Command = {
	name: "surface",
	summary:
		"List the public surface (exported names of entry-point modules) that mergeBase..head adds or removes; information for the Evidence Card and the reviewer.",
	usage: USAGE,
	judges: true,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => run(args, cwd),
};
