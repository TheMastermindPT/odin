// surface-entry.ts: which modules of one revision are public, for `odin surface`
// (surface.ts), read from git only (the files are never run):
//   JS/TS    a package (each tracked package.json outside node_modules) names its entry
//            points in `exports` (every string leaf; a `*` pattern takes every code file
//            under its folder), `main` and `types`. A built path (`dist/`, `lib/`,
//            `build/`, `out/`, and one flavor folder below them such as `dist/cjs/`) is
//            matched to its source under `src/` or the package folder, by any code
//            extension; `.d.ts` counts as its stem. A target that names a non-code file
//            (`.css`, `.json`, `*.svg`) is skipped. A code target that maps to no
//            tracked file breaks the manifest only under an `exports` map; with none,
//            a missing `main` or `types` is a note and deep imports still place it.
//   Python   a top-level package: `<pkg>/__init__.py` or `src/<pkg>/__init__.py`.
// A module is public when it is an entry point or re-exported from one, followed through
// every re-export (surface-names.ts jsReexports, pyReexports) inside the repository.
// Anything else the reader cannot place is possibly public, with why (R1: never read as
// internal): a module of a package with no `exports` map (a deep import reaches it), a
// Python submodule with no `_`-prefixed part (importable as `pkg.mod`), and a module no
// package covers, or whose package names no entry point, is broken, or under an
// `exports` map names one that maps to no tracked file. Internal is only a module no
// entry point reaches under an `exports` map, or a `_`-prefixed Python submodule. Each
// module's package is found through a folder lookup built once per revision.

import { posix } from "node:path";
import {
	extOf,
	isMedia,
	JS_CODE_EXTS,
} from "../skills/_shared/source-vocab.mjs";
import { gitProblem, runGit } from "./git.ts";
import { trackedFiles } from "./packet-impact.ts";
import type { AbsPath, RepoPath, Rev } from "./packet-types.ts";
import { jsReexports } from "./surface-names.ts";
import { pyReexports } from "./surface-python.ts";

export type Exposure = "public" | "internal" | "possibly public";

/** Why a module is possibly public: a deep import reaches it (a package with no
    `exports` map, a Python submodule), its entry points are unknown, or the manifest
    that would name them is broken (invalid, or naming an entry point no tracked file
    is). */
type Doubt = "deep import" | "entry unknown" | "entry broken";

/** A module's exposure; when possibly public, why, in words and as a Doubt. */
export type Exposed =
	| { readonly exposure: "public" | "internal" }
	| {
			readonly exposure: "possibly public";
			readonly why: string;
			readonly doubt: Doubt;
			/** A missing `main` or `types` target of its package (no `exports` map). */
			readonly missing?: string;
	  };

export type EntryMap = {
	readonly points: readonly RepoPath[];
	readonly exposureOf: (path: RepoPath) => Exposed;
};

/** One revision's files: what is tracked, and each file's text (read once). */
type Snapshot = {
	readonly tracked: ReadonlySet<RepoPath>;
	readonly text: (path: RepoPath) => string;
};

/** A folder (`""` for the root) and a path its package.json names, from that folder. */
type Named = { readonly dir: RepoPath; readonly rel: RepoPath };

const snapshotAt = (root: AbsPath, rev: Rev): Snapshot => {
	const tracked = new Set(trackedFiles(root, rev));
	const cache = new Map<RepoPath, string>();
	const text = (path: RepoPath): string => {
		const known = cache.get(path);
		if (known !== undefined) return known;
		const run = runGit(root, ["show", `${rev}:${path}`]);
		if (!run.ok)
			throw new Error(`cannot read ${path} at ${rev}: ${gitProblem(run)}`);
		cache.set(path, run.stdout);
		return run.stdout;
	};
	return { tracked, text };
};

export const isPython = (path: RepoPath): boolean => extOf(path) === "py";

const BUILT = /^(dist|lib|build|out)\//;
/** A built path under one flavor folder (`dist/cjs/`, `dist/esm/`), tried after the
    plain built path. */
const BUILT_FLAVOR = /^(dist|lib|build|out)\/[^/]+\//;
const DECLARATION = /\.d\.[cm]?ts$/;

/** `path` with a declaration suffix or a code extension cut; any other dot stays part
    of the stem (`src/api.v1` is the stem of `src/api.v1.ts`). */
const stemOf = (path: RepoPath): RepoPath => {
	if (DECLARATION.test(path)) return path.replace(DECLARATION, "");
	const ext = extOf(path);
	return JS_CODE_EXTS.includes(ext) ? path.slice(0, -(ext.length + 1)) : path;
};

/** The files `stem` may be, by every code extension, and as a folder's index. */
const codeFiles = (stem: RepoPath): RepoPath[] =>
	[stem, `${stem}/index`].flatMap((base) =>
		JS_CODE_EXTS.map((ext) => `${base}.${ext}`),
	);

const joined = ({ dir, rel }: Named): RepoPath =>
	posix.normalize(posix.join(dir, rel)).replace(/^\.\//, "");

/** The tracked file a package-relative entry names, mapped from a built path to its
    source; null when none is tracked. */
const sourceOf = (snap: Snapshot, { dir, rel }: Named): RepoPath | null => {
	const plain = rel.replace(/^\.\//, "");
	const exact = joined({ dir, rel: plain });
	if (snap.tracked.has(exact)) return exact;
	const stems = BUILT.test(plain)
		? [
				plain,
				plain.replace(BUILT, "src/"),
				plain.replace(BUILT, ""),
				plain.replace(BUILT_FLAVOR, "src/"),
				plain.replace(BUILT_FLAVOR, ""),
			]
		: [plain];
	const found = stems
		.flatMap((stem) => codeFiles(stemOf(stem)))
		.map((file) => joined({ dir, rel: file }))
		.find((file) => snap.tracked.has(file));
	return found ?? null;
};

/** The code files under the folder before a `*` pattern's star, mapped like sourceOf. */
const patternFiles = (snap: Snapshot, { dir, rel }: Named): RepoPath[] => {
	const prefix = (rel.replace(/^\.\//, "").split("*")[0] ?? "").replace(
		/[^/]*$/,
		"",
	);
	const folders = BUILT.test(prefix)
		? [prefix.replace(BUILT, "src/"), prefix.replace(BUILT, "")]
		: [prefix];
	const bases = folders.map((folder) =>
		folder === ""
			? dir === ""
				? ""
				: `${dir}/`
			: joined({ dir, rel: folder }),
	);
	return [...snap.tracked].filter(
		(file) =>
			JS_CODE_EXTS.includes(extOf(file)) &&
			bases.some((base) => file.startsWith(base)),
	);
};

/** Every string leaf of a package.json `exports` value. */
const leaves = (value: unknown): string[] => {
	if (typeof value === "string") return [value];
	if (Array.isArray(value)) return value.flatMap(leaves);
	if (typeof value === "object" && value !== null)
		return Object.values(value).flatMap(leaves);
	return [];
};

type Package = {
	readonly dir: RepoPath;
	readonly points: readonly RepoPath[];
	/** Why the package's entry points are unknown, or undefined when they are known. */
	readonly unknown?: string;
	/** True when they are unknown because the manifest is broken. */
	readonly broken?: true;
	/** True when the manifest has an `exports` map, which alone closes deep imports. */
	readonly closed?: true;
	/** With no `exports` map, the `main` or `types` targets that map to no tracked
	    file: a note, since a deep import still places the package's modules. */
	readonly missing?: string;
};

/** Extensions of an entry target that is no code module: styles, data, docs and
    binaries (media such as `.svg` or `.png` is isMedia's). */
const NOT_CODE_EXTS: ReadonlySet<string> = new Set([
	"css",
	"scss",
	"sass",
	"less",
	"styl",
	"json",
	"jsonc",
	"wasm",
	"node",
	"md",
	"mdx",
	"txt",
	"html",
	"map",
	"yaml",
	"yml",
	"toml",
	"ttf",
	"otf",
	"eot",
]);

/** True unless the target names a non-code file (`./style.css`, `./icons/*.svg`); a
    code extension, a declaration, an extensionless path or a bare `*` stays. */
const isCodeTarget = (rel: string): boolean =>
	!NOT_CODE_EXTS.has(extOf(rel)) && !isMedia(rel);

const targetsOf = (manifest: Record<string, unknown>): string[] =>
	[
		...leaves(manifest.exports),
		...[manifest.main, manifest.types].filter(
			(v): v is string => typeof v === "string",
		),
	].filter(isCodeTarget);

const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The manifest's fields, or why it is broken (unreadable, invalid, not an object). */
const manifestAt = (
	snap: Snapshot,
	file: RepoPath,
):
	| { readonly fields: Record<string, unknown> }
	| { readonly broken: string } => {
	let text: string;
	try {
		text = snap.text(file);
	} catch {
		return { broken: `${file} cannot be read` };
	}
	let manifest: unknown;
	try {
		manifest = JSON.parse(text);
	} catch {
		return { broken: `${file} is not valid JSON` };
	}
	return isRecord(manifest)
		? { fields: manifest }
		: { broken: `${file} is not a JSON object` };
};

const packageAt = (snap: Snapshot, file: RepoPath): Package => {
	const dir = folderOf(file);
	const read = manifestAt(snap, file);
	if ("broken" in read)
		return { dir, points: [], unknown: read.broken, broken: true };
	const { fields } = read;
	const targets = targetsOf(fields);
	if (targets.length === 0)
		return {
			dir,
			points: [],
			unknown: `${file} names no exports, main or types`,
		};
	const resolved = targets.map((rel) => filesOf(snap, { dir, rel }));
	const missing = targets.filter((_, i) => resolved[i]?.length === 0);
	const points = [...new Set(resolved.flat())];
	const gap =
		missing.length > 0
			? `${file} names ${missing.join(", ")}, which maps to no tracked file`
			: undefined;
	if (fields.exports == null)
		return gap === undefined ? { dir, points } : { dir, points, missing: gap };
	return gap === undefined
		? { dir, points, closed: true }
		: { dir, points, unknown: gap, broken: true };
};

/** The tracked files one manifest target names: a `*` pattern's, or one source. */
const filesOf = (snap: Snapshot, named: Named): RepoPath[] => {
	if (named.rel.includes("*")) return patternFiles(snap, named);
	const source = sourceOf(snap, named);
	return source === null ? [] : [source];
};

const isManifestFile = (path: RepoPath): boolean =>
	posix.basename(path) === "package.json" && !/(^|\/)node_modules\//.test(path);

/** The folder of `path` (`""` for the root). */
const folderOf = (path: RepoPath): RepoPath => {
	const dir = posix.dirname(path);
	return dir === "." ? "" : dir;
};

/** A lookup of the deepest of `byDir`'s folders that holds a path, each folder's
    answer kept, so one revision's every module costs one walk per folder. */
const deepestHolder = <T>(
	byDir: ReadonlyMap<RepoPath, T>,
): ((path: RepoPath) => T | undefined) => {
	const known = new Map<RepoPath, T | undefined>();
	const holderOf = (dir: RepoPath): T | undefined => {
		if (known.has(dir)) return known.get(dir);
		const own = byDir.get(dir);
		const found =
			own !== undefined || dir === "" ? own : holderOf(folderOf(dir));
		known.set(dir, found);
		return found;
	};
	return (path) => holderOf(folderOf(path));
};

const PY_PACKAGE = /^(?:src\/)?[^/]+\/__init__\.py$/;

/** The tracked files a JS/TS re-export source names, relative to `from`. */
const jsTargets = (snap: Snapshot, from: RepoPath): RepoPath[] =>
	jsReexports(snap.text(from))
		.filter((spec) => spec.startsWith("."))
		.flatMap((spec) => {
			const rel = joined({ dir: posix.dirname(from), rel: spec });
			if (snap.tracked.has(rel)) return [rel];
			const found = codeFiles(stemOf(rel)).find((f) => snap.tracked.has(f));
			return found === undefined ? [] : [found];
		});

/** The folder of each top-level Python package, by its import name. */
type PyPackages = ReadonlyMap<string, RepoPath>;

/** The tracked files a Python re-export source names, from `from`. */
const pyTargets = (
	snap: Snapshot,
	pkgs: PyPackages,
	from: RepoPath,
): RepoPath[] =>
	pyReexports(snap.text(from)).flatMap((spec) => {
		const dots = /^\.*/.exec(spec)?.[0].length ?? 0;
		const parts = spec.slice(dots).split(".").filter(Boolean);
		let base: string | undefined;
		if (dots > 0) {
			base = posix.dirname(from);
			for (let up = 1; up < dots; up += 1) base = posix.dirname(base);
		} else base = pkgs.get(parts.shift() ?? "");
		if (base === undefined) return [];
		const stem = [base, ...parts].join("/");
		return [`${stem}.py`, `${stem}/__init__.py`].filter((f) =>
			snap.tracked.has(f),
		);
	});

/** Every module reached from `points` through re-exports, the points included. */
const closure = (
	points: readonly RepoPath[],
	next: (from: RepoPath) => RepoPath[],
): Set<RepoPath> => {
	const seen = new Set<RepoPath>();
	const queue = [...points];
	while (queue.length > 0) {
		const from = queue.shift() as string;
		if (seen.has(from)) continue;
		seen.add(from);
		queue.push(...next(from));
	}
	return seen;
};

const possibly = (why: string, doubt: Doubt): Exposed => ({
	exposure: "possibly public",
	why,
	doubt,
});

/** A JS/TS module no entry point reaches: internal only under an `exports` map. */
const jsExposure = (pkg: Package | undefined, path: RepoPath): Exposed => {
	if (pkg === undefined)
		return possibly(
			`${path}: no package.json holds it, so its entry points are unknown`,
			"entry unknown",
		);
	if (pkg.unknown !== undefined)
		return possibly(
			`${path}: entry points unknown (${pkg.unknown})`,
			pkg.broken === true ? "entry broken" : "entry unknown",
		);
	if (pkg.closed === true) return { exposure: "internal" };
	return {
		exposure: "possibly public",
		why: `${path}: ${posix.join(pkg.dir, "package.json")} has no exports map, so a deep import reaches it`,
		doubt: "deep import",
		...(pkg.missing === undefined ? {} : { missing: pkg.missing }),
	};
};

/** A Python module no `__init__.py` re-exports: internal only when a folder or file
    under its package is `_`-prefixed; else importable as `pkg.mod`. */
const pyExposure = (dir: RepoPath | undefined, path: RepoPath): Exposed => {
	if (dir === undefined)
		return possibly(
			`${path}: no Python package (__init__.py) holds it, so its entry points are unknown`,
			"entry unknown",
		);
	const parts = path.slice(dir.length + 1).split("/");
	if (parts.at(-1) === "__init__.py") parts.pop();
	if (parts.some((part) => part.startsWith("_")))
		return { exposure: "internal" };
	return possibly(
		`${path}: importable as a submodule of the ${posix.basename(dir)} package`,
		"deep import",
	);
};

/** The public modules and entry points of the revision `rev`. */
export const entryMapAt = (root: AbsPath, rev: Rev): EntryMap => {
	const snap = snapshotAt(root, rev);
	const packages = [...snap.tracked]
		.filter(isManifestFile)
		.map((file) => packageAt(snap, file));
	const pyInits = [...snap.tracked].filter((f) => PY_PACKAGE.test(f));
	const pyPackages: PyPackages = new Map(
		pyInits.map((init) => {
			const dir = posix.dirname(init);
			return [posix.basename(dir), dir];
		}),
	);
	const jsPoints = packages.flatMap((p) => p.points);
	const isPublic = new Set([
		...closure(jsPoints, (from) =>
			isPython(from) ? [] : jsTargets(snap, from),
		),
		...closure(pyInits, (from) =>
			isPython(from) ? pyTargets(snap, pyPackages, from) : [],
		),
	]);
	const packageOf = deepestHolder(new Map(packages.map((p) => [p.dir, p])));
	const pyPackageOf = deepestHolder(
		new Map([...pyPackages.values()].map((d) => [d, d])),
	);
	const exposureOf = (path: RepoPath): Exposed => {
		if (isPublic.has(path)) return { exposure: "public" };
		return isPython(path)
			? pyExposure(pyPackageOf(path), path)
			: jsExposure(packageOf(path), path);
	};
	return {
		points: [...new Set([...jsPoints, ...pyInits])].sort(),
		exposureOf,
	};
};
