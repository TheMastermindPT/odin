// scan-drift.ts — lockfile drift for `odin scan` (scan.ts), in `--range` and `--staged`
// only: a package.json whose dependency fields change while its nearest npm-family
// lockfile does not.
//
//   which files      every changed package.json (status A, M, C, R or T, never D), both
//                    sides from git: the range's base and head, or HEAD and the index;
//                    an added one is compared against {}. A link is never parsed.
//   which fields     dependencies, devDependencies, optionalDependencies,
//                    peerDependencies, overrides, resolutions and pnpm.overrides, deep
//                    and ignoring key order and whitespace; an absent field is {}.
//   which lockfile   the nearest pnpm-lock.yaml, package-lock.json, yarn.lock, bun.lock
//                    or bun.lockb in the file's folder or above it, up to the root, on
//                    the head side only (scan-git.ts headSidePaths). Several in that
//                    folder: it counts as updated when any of them changed. None at all:
//                    no check and no finding.
//
// A blob over 2 MiB on either side is `too-large`, one that is missing, not JSON, or not
// a JSON object is `unreadable`; its text is never echoed. Manifests of other
// ecosystems, `--all`, an unborn HEAD in `--staged` and a linked package.json are not
// checked, each with a diagnostic, never silently.

import { posix } from "node:path";
import {
	blobSizes,
	type GitRepo,
	headIsBorn,
	headSidePaths,
	MAX_BLOB_BYTES,
	readBlobs,
	type ScanMode,
	type Target,
} from "./scan-git.ts";

type DriftHit = {
	readonly file: string;
	readonly line: null;
	readonly rule_id: "lockfile-drift" | "unreadable" | "too-large";
};
/** `lockfiles` maps each drifted package.json to the lockfile to update: the first of
    its nearest folder's lockfiles in LOCKFILE_NAMES order. */
export type DriftResult = {
	readonly hits: DriftHit[];
	readonly diagnostics: string[];
	readonly lockfiles: ReadonlyMap<string, string>;
};

const LOCKFILE_NAMES: readonly string[] = [
	"pnpm-lock.yaml",
	"package-lock.json",
	"yarn.lock",
	"bun.lock",
	"bun.lockb",
];
const LOCKFILES: ReadonlySet<string> = new Set(LOCKFILE_NAMES);

/** The one lockfile of `lockfiles` (one folder's) to name in a fix. */
const preferredLockfile = (lockfiles: readonly string[]): string => {
	const rank = (path: string): number =>
		LOCKFILE_NAMES.indexOf(posix.basename(path));
	return [...lockfiles].sort((a, b) => rank(a) - rank(b))[0] ?? "";
};
const DEPENDENCY_FIELDS = [
	["dependencies"],
	["devDependencies"],
	["optionalDependencies"],
	["peerDependencies"],
	["overrides"],
	["resolutions"],
	["pnpm", "overrides"],
];
// The manifests of other ecosystems, by file name: not read yet.
const OTHER_MANIFESTS: readonly (readonly [RegExp, string])[] = [
	[/^pyproject\.toml$/, "Python"],
	[/^requirements.*\.txt$/, "Python"],
	[/^Cargo\.toml$/, "Rust"],
	[/^go\.mod$/, "Go"],
	[/^Gemfile$/, "Ruby"],
	[/^composer\.json$/, "PHP"],
];
const CHANGED = new Set(["A", "M", "C", "R", "T"]);

const notChecked = (why: string): string =>
	`lockfile drift not checked: ${why}`;

type Json = { readonly [key: string]: unknown };
const isObject = (value: unknown): value is Json =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** `value` with every object's keys sorted, so equal JSON compares equal as text. */
const sorted = (value: unknown): unknown => {
	if (Array.isArray(value)) return value.map(sorted);
	if (!isObject(value)) return value;
	return Object.fromEntries(
		Object.keys(value)
			.sort()
			.map((key) => [key, sorted(value[key])]),
	);
};

/** The dependency fields of a package.json root, as one comparable text. */
const dependencyText = (root: Json): string =>
	JSON.stringify(
		DEPENDENCY_FIELDS.map((path) => {
			const value = path.reduce<unknown>(
				(at, key) => (isObject(at) ? at[key] : undefined),
				root,
			);
			return sorted(value ?? {});
		}),
	);

/** The dependency text of a blob, or null when it is not a JSON object. */
const parsed = (bytes: Buffer): string | null => {
	try {
		const root: unknown = JSON.parse(bytes.toString("utf-8").replace(/^﻿/, ""));
		return isObject(root) ? dependencyText(root) : null;
	} catch {
		return null;
	}
};

/** Each folder (`.` for the root) and the lockfiles in it. */
const lockfilesByFolder = (paths: readonly string[]): Map<string, string[]> => {
	const byFolder = new Map<string, string[]>();
	for (const path of paths) {
		if (!LOCKFILES.has(posix.basename(path))) continue;
		const folder = posix.dirname(path);
		byFolder.set(folder, [...(byFolder.get(folder) ?? []), path]);
	}
	return byFolder;
};

/** The lockfiles of the nearest folder at or above `file` that holds any; null for none. */
const nearestLockfiles = (
	file: string,
	byFolder: Map<string, string[]>,
): string[] | null => {
	let folder = posix.dirname(file);
	for (;;) {
		const found = byFolder.get(folder);
		if (found) return found;
		if (folder === ".") return null;
		folder = posix.dirname(folder);
	}
};

/** The not-checked diagnostic of another ecosystem's manifest; none for any other file. */
const otherManifest = (target: Target): string[] => {
	const name = posix.basename(target.path);
	const match = OTHER_MANIFESTS.find(([pattern]) => pattern.test(name));
	return match
		? [notChecked(`${target.path} (${match[1]} manifests are not read yet)`)]
		: [];
};

type Side = { readonly oid: string; readonly size: number | null };
type BlobReader = {
	readonly sizes: Map<string, number | null>;
	readonly blobs: Map<string, Buffer | null>;
};

/** The dependency text of one side, or the rule id of why it cannot be read. */
const sideText = (
	side: Side,
	reader: BlobReader,
): string | "unreadable" | "too-large" => {
	if (side.size !== null && side.size > MAX_BLOB_BYTES) return "too-large";
	const bytes = side.size === null ? null : reader.blobs.get(side.oid);
	return (bytes && parsed(bytes)) ?? "unreadable";
};

/** The drift hit of one package.json whose lockfile did not change; none when its
    dependency fields are the same on both sides. */
const manifestHit = (target: Target, reader: BlobReader): DriftHit[] => {
	const sideOf = (oid: string): Side => ({
		oid,
		size: reader.sizes.get(oid) ?? null,
	});
	const after = sideText(sideOf(target.oid), reader);
	const before =
		target.oldOid === null
			? dependencyText({})
			: sideText(sideOf(target.oldOid), reader);
	const broken = [before, after].find(
		(text) => text === "too-large" || text === "unreadable",
	);
	if (broken === "too-large" || broken === "unreadable")
		return [{ file: target.path, line: null, rule_id: broken }];
	return before === after
		? []
		: [{ file: target.path, line: null, rule_id: "lockfile-drift" }];
};

/** The sizes and bytes of both sides of `targets`, sized before anything is read. */
const readerOf = (repo: GitRepo, targets: readonly Target[]): BlobReader => {
	const oids = targets.flatMap((t) =>
		t.oldOid === null ? [t.oid] : [t.oid, t.oldOid],
	);
	const sizes = blobSizes(repo, oids);
	const small = [...sizes].flatMap(([oid, size]) =>
		size !== null && size <= MAX_BLOB_BYTES ? [{ oid, size }] : [],
	);
	return { sizes, blobs: readBlobs(repo, small) };
};

/** The package.json targets to compare: not links, with a nearest lockfile. */
const manifestsToCompare = (
	repo: GitRepo,
	mode: Exclude<ScanMode, { kind: "all" }>,
	manifests: readonly Target[],
) => {
	if (manifests.length === 0) return [];
	const byFolder = lockfilesByFolder(headSidePaths(repo, mode));
	return manifests.flatMap((target) => {
		const lockfiles = nearestLockfiles(target.path, byFolder);
		return lockfiles === null ? [] : [{ target, lockfiles }];
	});
};

/** The lockfile drift of `targets` (every file `mode` changes), with what was not
    checked and why. */
export const lockfileDrift = (
	repo: GitRepo,
	mode: ScanMode,
	targets: readonly Target[],
): DriftResult => {
	if (mode.kind === "all")
		return {
			hits: [],
			diagnostics: [notChecked("--all reads files, not changes")],
			lockfiles: new Map(),
		};
	if (mode.kind === "staged" && !headIsBorn(repo))
		return {
			hits: [],
			diagnostics: [notChecked("unborn HEAD")],
			lockfiles: new Map(),
		};
	const changed = targets.filter((t) => CHANGED.has(t.status));
	const manifests = changed.filter(
		(t) => posix.basename(t.path) === "package.json",
	);
	const diagnostics = [
		...changed.flatMap(otherManifest),
		...manifests
			.filter((t) => t.link)
			.map((t) => notChecked(`${t.path} (a symbolic link is never read)`)),
	];
	const compared = manifestsToCompare(
		repo,
		mode,
		manifests.filter((t) => !t.link),
	);
	const reader = readerOf(
		repo,
		compared.map(({ target }) => target),
	);
	const changedPaths = new Set(targets.map((t) => t.path));
	const hits = compared.flatMap(({ target, lockfiles }) => {
		const hit = manifestHit(target, reader);
		const updated = lockfiles.some((path) => changedPaths.has(path));
		return updated ? hit.filter((h) => h.rule_id !== "lockfile-drift") : hit;
	});
	const lockfiles = new Map(
		compared.map(({ target, lockfiles: found }) => [
			target.path,
			preferredLockfile(found),
		]),
	);
	return { hits, diagnostics, lockfiles };
};
