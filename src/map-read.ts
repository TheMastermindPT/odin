// map-read.ts — the effort maps of a repository (W3c S4a M1, M2): every
// `docs/maps/*.md` (or the one an effort names), each parsed by map-file.ts, then each
// item's `ref` checked on disk: a repository path (relative, `/`-separated), never
// leaving the repository by `..` or through a link (realPosix containment), naming a
// file that is there. A ref under `.odin/` is read where `odin status` reads `.odin/`
// (status-home.ts: the main checkout of a linked worktree whose `.odin/` is
// gitignored); any other under the worktree's top folder.
//
// An absent `docs/maps/` is no maps. One that cannot be listed (a link to a missing
// folder, a file) throws, never "0 maps" (degrade-distinguishes-broken). Another Markdown
// file there (a README, a game level) is no map: it is skipped, and every caller names
// what was skipped; one that means to be a map (map-file.ts meansMap) is listed, however
// broken.

import {
	type Dirent,
	lstatSync,
	readdirSync,
	readFileSync,
	statSync,
} from "node:fs";
import { isAbsolute, join, posix } from "node:path";
import { realPosix } from "../skills/_shared/real-path.mjs";
import {
	EFFORT_PATTERN,
	type EffortMap,
	mapDoubt,
	meansMap,
	parseMap,
} from "./map-file.ts";
import type { AbsPath } from "./packet-types.ts";

const MAPS_DIR = "docs/maps";

/** Where refs are read: the worktree's top folder and the home of its `.odin/`. */
export type Roots = { readonly root: AbsPath; readonly home: AbsPath };

/** One map file read: its effort (the file name), repo path, the map (null when
    broken), its problems (each prefixed with the path) and its notes. */
export type MapRead = {
	readonly effort: string;
	readonly path: string;
	readonly map: EffortMap | null;
	readonly problems: readonly string[];
	readonly notes: readonly string[];
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** A Markdown file in `docs/maps/` that is not read as a map: the line naming it, and
    whether it may be a damaged map that hides a dependency (map-file.ts mapDoubt). */
type Skipped = { readonly note: string; readonly mayHide: boolean };

/** Every map file by its effort, and what was skipped, for the caller to name. */
type MapList = {
	readonly efforts: readonly string[];
	readonly skipped: readonly Skipped[];
};

/** Why the file `name` is skipped, or null for a map (map-file.ts meansMap) or a file
    that cannot be read: those stay listed, and readMap says what is wrong. */
const skippedAt = (dir: string, name: string): Skipped | null => {
	const read = readText(join(dir, name));
	if ("problem" in read || meansMap(read.text)) return null;
	const doubt = mapDoubt(read.text);
	const why =
		doubt === null ? " (no odin-map block)" : `, but it may be one (${doubt})`;
	return {
		note: `${MAPS_DIR}/${name}: not read as a map${why}`,
		mayHide: doubt !== null,
	};
};

/** The names of the Markdown files in the maps folder `dir`, sorted; none without it. */
const markdownIn = (dir: string): string[] => {
	const there = lstatSync(dir, { throwIfNoEntry: false });
	if (there === undefined) return [];
	if (there.isFile()) throw new Error(`${MAPS_DIR}: not a folder`);
	let entries: Dirent[];
	try {
		entries = readdirSync(dir, { withFileTypes: true });
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		throw new Error(
			code === "ENOENT"
				? `${MAPS_DIR}: is a link to a missing folder`
				: `${MAPS_DIR}: cannot list the folder: ${messageOf(error)}`,
		);
	}
	return entries
		.filter((e) => !e.isDirectory() && e.name.endsWith(".md"))
		.map((e) => e.name)
		.sort();
};

/** The efforts with a map file under `root`, by name, and the files skipped; none
    without `docs/maps/`. */
export const listEfforts = (root: AbsPath): MapList => {
	const dir = join(root, ...MAPS_DIR.split("/"));
	const files = markdownIn(dir).map((name) => ({
		name,
		skip: skippedAt(dir, name),
	}));
	return {
		efforts: files
			.filter(({ skip }) => skip === null)
			.map(({ name }) => name.slice(0, -".md".length)),
		skipped: files.flatMap(({ skip }) => skip ?? []),
	};
};

/** One item's ref, as the map names it. */
type ItemRef = { readonly id: string; readonly ref: string };

/** A ref resolved on disk: the folder it must stay in and the path it names. */
type Target = { readonly base: AbsPath; readonly abs: string };

const isInside = ({ base, abs }: Target): boolean => {
	const top = realPosix(base);
	const real = realPosix(abs);
	return real === top || real.startsWith(`${top}/`);
};

/** Why the ref is not a repository path by its spelling alone (absolute, a drive, a
    backslash, climbing out by `..`), or null. */
const FOREIGN_PATH = /^[A-Za-z]:|\\/;

const lexicalProblem = ({ ref }: ItemRef): string | null => {
	if (isAbsolute(ref) || FOREIGN_PATH.test(ref))
		return " is not a repository path";
	const norm = posix.normalize(ref);
	return norm === ".." || norm.startsWith("../")
		? " escapes the repository"
		: null;
};

/** Why the target is not a file inside its base (a link out included), or null. */
const onDiskProblem = (target: Target): string | null => {
	if (lstatSync(target.abs, { throwIfNoEntry: false }) === undefined)
		return ": no such file";
	if (!isInside(target)) return " escapes the repository";
	try {
		return statSync(target.abs).isFile() ? null : " is not a file";
	} catch {
		return ": no such file";
	}
};

/** Where the ref is read: under the home of `.odin/` for an `.odin/` path. */
const targetOf = (roots: Roots, { ref }: ItemRef): Target => {
	const parts = posix.normalize(ref).split("/");
	const base = parts[0] === ".odin" ? roots.home : roots.root;
	return { base, abs: join(base, ...parts) };
};

/** The problem line of an item whose ref is not a readable file inside the
    repository (`item b: ref x.md: no such file`), or none. */
const refLines = (roots: Roots, item: ItemRef): string[] => {
	const why = lexicalProblem(item) ?? onDiskProblem(targetOf(roots, item));
	return why === null ? [] : [`item ${item.id}: ref ${item.ref}${why}`];
};

const readText = (abs: string): { text: string } | { problem: string } => {
	if (lstatSync(abs, { throwIfNoEntry: false }) === undefined)
		return { problem: "no such map" };
	try {
		return { text: readFileSync(abs, "utf-8") };
	} catch (error) {
		return { problem: `cannot read: ${messageOf(error)}` };
	}
};

/** The map of `effort` under `roots`, with every problem found. */
export const readMap = (roots: Roots, effort: string): MapRead => {
	const path = `${MAPS_DIR}/${effort}.md`;
	const at = (problems: readonly string[]) =>
		problems.map((p) => `${path}: ${p}`);
	const named = EFFORT_PATTERN.test(effort)
		? []
		: [`effort name ${effort} must match ${EFFORT_PATTERN.source}`];
	const read = readText(join(roots.root, ...path.split("/")));
	if ("problem" in read)
		return {
			effort,
			path,
			map: null,
			problems: at([...named, read.problem]),
			notes: [],
		};
	const parsed = parseMap(read.text, effort);
	const refs = parsed.refs.flatMap((item) => refLines(roots, item));
	const problems = [...named, ...parsed.problems, ...refs];
	return {
		effort,
		path,
		map: problems.length === 0 ? parsed.map : null,
		problems: at(problems),
		notes: at(parsed.notes),
	};
};

/** The map of `effort`, or every map and the files skipped when it is undefined. */
export const readMaps = (
	roots: Roots,
	effort?: string,
): {
	readonly reads: readonly MapRead[];
	readonly skipped: MapList["skipped"];
} => {
	const { efforts, skipped } =
		effort === undefined
			? listEfforts(roots.root)
			: { efforts: [effort], skipped: [] };
	return { reads: efforts.map((e) => readMap(roots, e)), skipped };
};
