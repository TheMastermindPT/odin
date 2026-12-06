// evidence-danger.ts — how hard the range is to undo, and how far it reaches, for the
// Evidence Card. Over the range's changed files minus the ones lane never judges
// (isLaneExcluded):
//   door    `one-way` when any path is a migration, a schema or API-surface file
//           (SCHEMA_KINDS), an env file, a CI config, a container file or a dependency
//           manifest, or a public module that lost exported names (`public api
//           removed`, from `odin surface`'s rows, surface.ts), each such path listed
//           with its kinds. A public module that only gained names is listed as
//           `public api added` and keeps the door from one-way. A possibly public
//           module counts as public; an internal one never counts. Else `unknown`,
//           with why, when the surface was not seen: `odin surface` threw, a manifest
//           placing a changed module is broken, or a module that is not internal had
//           its names guessed. Else `two-way`. A one-way door whose surface also went
//           unseen keeps that why too, so it is never silent.
//   blast   the files, their modules and areas (seam-fit-metrics.ts), and the co-change
//           ripple at head: files likely also affected, or unknown with why.

import { isLaneExcluded } from "../skills/_shared/lane.mjs";
import {
	isCiConfig,
	isContainerFile,
	isEnvFile,
	isManifest,
	isMigration,
	SCHEMA_KINDS,
} from "../skills/_shared/source-vocab.mjs";
import type { Range } from "./evidence-range.ts";
import { trackedFiles } from "./packet-impact.ts";
import {
	areasOf,
	modulesOf,
	type Ripple,
	rippleOf,
} from "./seam-fit-metrics.ts";
import type { SurfaceModule } from "./surface.ts";

const FILE_KINDS: readonly (readonly [string, (path: string) => boolean])[] = [
	["migration", isMigration],
	...SCHEMA_KINDS,
	["env file", isEnvFile],
	["ci config", isCiConfig],
	["container file", isContainerFile],
	["dependency manifest", isManifest],
];

type DangerPath = {
	readonly path: string;
	readonly kinds: readonly string[];
};

export type Danger =
	| {
			readonly door: "two-way";
			readonly paths: readonly DangerPath[];
	  }
	| {
			readonly door: "one-way";
			/** What of the public surface went unseen, when any of it did. */
			readonly why?: string;
			readonly paths: readonly DangerPath[];
	  }
	| {
			readonly door: "unknown";
			/** What of the public surface went unseen. */
			readonly why: string;
			readonly paths: readonly DangerPath[];
	  };

/** What `odin surface` saw of the range: its rows, and each reason part of it went
    unseen (it threw, or a manifest placing a changed module is broken). */
export type SurfaceSeen = {
	readonly rows: readonly SurfaceModule[];
	readonly unseen: readonly string[];
};

const NOTHING_SEEN: SurfaceSeen = { rows: [], unseen: [] };

export type Blast = {
	readonly files: readonly string[];
	readonly modules: readonly string[];
	readonly areas: readonly string[];
	readonly ripple: Ripple;
};

/** The judged paths of the range. */
export const judgedPaths = (range: Range): string[] =>
	range.files.map((f) => f.path).filter((path) => !isLaneExcluded(path));

const REMOVED = "public api removed";
const ADDED = "public api added";

/** The public-surface kinds of one module row; an internal one has none. */
const surfaceKinds = (row: SurfaceModule | undefined): string[] => {
	if (row === undefined || row.exposure === "internal") return [];
	return [
		...(row.removed.length > 0 ? [REMOVED] : []),
		...(row.added.length > 0 ? [ADDED] : []),
	];
};

/** Why the surface cannot vouch for a two-way door: each unseen part, then the modules
    that are not internal and whose names were guessed. */
const unseenOf = (surface: SurfaceSeen): string[] => {
	const guessed = surface.rows
		.filter((row) => row.guessed === true && row.exposure !== "internal")
		.map((row) => row.path);
	return [
		...surface.unseen,
		...(guessed.length > 0 ? [`names guessed in ${guessed.join(", ")}`] : []),
	];
};

/** The danger of `paths`, with what `odin surface` (surface.ts) saw when given: a row's
    path is judged even when a rename left it out of `paths`. */
export const dangerOf = (
	paths: readonly string[],
	surface: SurfaceSeen = NOTHING_SEEN,
): Danger => {
	const rows = new Map(surface.rows.map((row) => [row.path, row]));
	const all = [...new Set([...paths, ...rows.keys()])];
	const flagged = all.flatMap((path) => {
		const kinds = [
			...FILE_KINDS.filter(([, test]) => test(path)).map(([kind]) => kind),
			...surfaceKinds(rows.get(path)),
		];
		return kinds.length > 0 ? [{ path, kinds }] : [];
	});
	const oneWay = flagged.some((d) => d.kinds.some((kind) => kind !== ADDED));
	const unseen = unseenOf(surface);
	const why = unseen.length > 0 ? { why: unseen.join("; ") } : null;
	if (oneWay) return { door: "one-way", ...why, paths: flagged };
	return why === null
		? { door: "two-way", paths: flagged }
		: { door: "unknown", ...why, paths: flagged };
};

/** What of the public surface went unseen, whatever the door, or null when none. */
export const unseenWhy = (danger: Danger): string | null =>
	"why" in danger && danger.why !== undefined ? danger.why : null;

export const blastOf = (
	range: Range,
	paths: readonly string[],
): { blast: Blast; notes: string[] } => {
	const entries = paths.map((path) => ({ path, pattern: false }));
	const atHead = new Set(trackedFiles(range.root, range.head));
	const modules = modulesOf(entries);
	const { ripple, notes } = rippleOf(
		{
			root: range.root,
			rev: range.head,
			noRev: "",
			caseless: process.platform === "win32",
		},
		entries,
		paths.filter((path) => atHead.has(path)),
	);
	return {
		blast: { files: [...paths], modules, areas: areasOf(modules), ripple },
		notes,
	};
};
