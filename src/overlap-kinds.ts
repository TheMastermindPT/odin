// overlap-kinds.ts: the result of one pair of features (odin overlap, overlap.ts). In
// this order:
//   depends        the map says one needs the other (overlap-map.ts): refused;
//   unknown        a side has no feature, no designed slice, or files that cannot be read:
//                  "cannot tell yet", never clear;
//   shared-source  both change a file that is no guide: one after the other, the
//                  developer decides;
//   shared-guides  both change guides, manifests or lists only: allowed, the files named;
//   clear          no shared file.
// A guide is AGENTS.md, CLAUDE.md, a README or a CHANGELOG, a package manifest, a
// requirements list or a lock file; any other file, other Markdown too, is source. On
// Windows one name in two cases is one file. Pure.
//
// Importable: pairResult, Side, Merge, Dependency, Result.

import { posix } from "node:path";

/** Package manifests and lock files, by file name. */
const LISTS: ReadonlySet<string> = new Set([
	"package.json",
	"package-lock.json",
	"pnpm-lock.yaml",
	"pnpm-workspace.yaml",
	"yarn.lock",
	"bun.lock",
	"pyproject.toml",
	"uv.lock",
	"poetry.lock",
	"Pipfile",
	"Pipfile.lock",
	"Cargo.toml",
	"Cargo.lock",
	"go.mod",
	"go.sum",
	"AGENTS.md",
	"CLAUDE.md",
]);

/** Whether `path` is a guide, a manifest or a list, which two features may share. */
const isGuide = (path: string): boolean => {
	const name = posix.basename(path);
	return (
		LISTS.has(name) ||
		/^(?:README|CHANGELOG)(?:\.[^/]*)?$/i.test(name) ||
		/^requirements[^/]*\.txt$/i.test(name)
	);
};

/** One feature's worktree, as the pair check reads it (overlap-side.ts). */
export type Side = {
	readonly path: string;
	readonly branch: string | null;
	readonly feature: string | null;
	/** Whether the feature has a slice file. */
	readonly designed: boolean;
	/** Changed on the branch since its merge-base, and declared by approved slices
	    not built yet. */
	readonly files: readonly string[];
	/** Why its files cannot be told; null when they can. */
	readonly problem: string | null;
};

/** The trial merge of the two branch tips. */
export type Merge = {
	readonly status: "clean" | "conflict" | "not-available";
	readonly files: readonly string[];
	readonly why: string | null;
};

/** One needs the other in a map: the map's path, the chain of items, and the worktree of
    the one that needs the other. */
export type Dependency = {
	readonly map: string;
	readonly reason: string;
	readonly needs: string;
};

export const KINDS = [
	"depends",
	"shared-source",
	"shared-guides",
	"clear",
	"unknown",
] as const;
type Kind = (typeof KINDS)[number];

export type Result = {
	readonly result: Kind;
	readonly reason: string;
	readonly map: string | null;
	/** With `depends`, the worktree of the feature that needs the other; else null. */
	readonly needs: string | null;
	/** What the check could not tell, such as a feature that no map names. */
	readonly notes: readonly string[];
	readonly shared: {
		readonly source: readonly string[];
		readonly guides: readonly string[];
	};
};

const nameOf = (side: Side): string => side.feature ?? side.branch ?? side.path;

/** Why the pair cannot be told yet, or null when it can. */
const untold = (one: Side, two: Side): string | null => {
	for (const side of [one, two]) {
		if (side.feature === null)
			return `cannot tell yet: ${nameOf(side)} has no feature on its branch`;
		if (side.problem !== null)
			return `cannot tell yet: ${nameOf(side)}: ${side.problem}`;
		if (!side.designed)
			return `cannot tell yet: ${nameOf(side)} has no designed slice; checked again at its first contract`;
	}
	return null;
};

/** A file name as it is compared: one name in two cases is one file on Windows. */
const keyOf = (path: string): string =>
	process.platform === "win32" ? path.toLowerCase() : path;

const sharedOf = (one: Side, two: Side): Result["shared"] => {
	const theirs = new Set(two.files.map(keyOf));
	const both = [...new Set(one.files)]
		.filter((f) => theirs.has(keyOf(f)))
		.sort();
	return {
		source: both.filter((f) => !isGuide(f)),
		guides: both.filter(isGuide),
	};
};

const filesReason = (
	shared: Result["shared"],
): Pick<Result, "result" | "reason"> => {
	if (shared.source.length > 0)
		return {
			result: "shared-source",
			reason: `both change ${shared.source.join(", ")}; recommendation: one after the other, you decide`,
		};
	if (shared.guides.length > 0)
		return {
			result: "shared-guides",
			reason: `may run together; both change ${shared.guides.join(", ")}`,
		};
	return { result: "clear", reason: "no shared file" };
};

/** The result of the pair `one`, `two`, given what the maps say: the dependency they
    name, or null, and what they could not tell. */
export const pairResult = (
	one: Side,
	two: Side,
	{
		dependency,
		notes,
	}: {
		readonly dependency: Dependency | null;
		readonly notes: readonly string[];
	},
): Result => {
	const shared = sharedOf(one, two);
	const { map = null, needs = null } = dependency ?? {};
	const base = { map, needs, notes, shared };
	if (dependency !== null)
		return { ...base, result: "depends", reason: dependency.reason };
	const why = untold(one, two);
	if (why !== null) return { ...base, result: "unknown", reason: why };
	return { ...base, ...filesReason(shared) };
};
