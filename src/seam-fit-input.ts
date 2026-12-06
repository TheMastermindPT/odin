// seam-fit-input.ts — the predicted touch set `odin seam-fit` measures: the paths of a
// `--from` document's "Predicted Touch Set" list, and every given path made
// repository-relative, `/`-separated and deduplicated.
//
// The `--from` grammar: the first heading `## Predicted Touch Set` or `### Predicted Touch
// Set` outside a code fence (fences.mjs), up to the next heading of the same level or
// higher; of each list item (`- ` or `* `) in it, only the backticked token right after
// the bullet. Other backticks on the line are prose.
//
// A path is broken when it leaves the repository (absolute elsewhere, or climbing out
// with `..`). A folder (trailing `/`) or a glob is kept as a pattern: it counts for
// modules and areas but has no history. A file path not tracked at the revision is new.
// With `caseless` (Windows), paths differing only in case are one path, spelled as git
// tracks it when it is tracked.

import { isAbsolute, posix, relative } from "node:path";
import { parseFences } from "../skills/_shared/fences.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import type { AbsPath, GivenPath, Markdown, RepoPath } from "./packet-types.ts";

const TOUCH_SET = /^(#{2,3})\s+Predicted Touch Set\s*$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s|$)/;
const ITEM = /^\s*[-*]\s+`([^`]+)`/;
const PATTERN = /\/$|[*?[\]{}]/;

/** The lines of `text` outside every code fence (an unclosed one runs to the end). */
const unfencedLines = (text: Markdown): string[] => {
	const { fences, unterminated } = parseFences(text);
	const spans = [
		...fences,
		...[unterminated ?? []].flat().map((f) => ({ ...f, end: Infinity })),
	];
	/** True when the 1-based line `n` is a fence line or inside one. */
	const fenced = (n: number) => spans.some((f) => n >= f.start && n <= f.end);
	return text.split(/\r?\n/).filter((_, i) => !fenced(i + 1));
};

/** The first backticked token of each list item in the "Predicted Touch Set" section of
    `text`; throws when the document has no such heading outside a fence. */
export const pathsFromDoc = (text: Markdown, file: string): GivenPath[] => {
	const lines = unfencedLines(text);
	const at = lines.findIndex((line) => TOUCH_SET.test(line));
	if (at < 0)
		throw new Error(`--from ${file} has no "Predicted Touch Set" heading`);
	const level = headingLevel(lines[at] ?? "");
	// A closing "#" heading ends the section at the end of the document too.
	const rest = [...lines.slice(at + 1), "#"];
	const end = rest.findIndex((line) => headingLevel(line) <= level);
	return rest.slice(0, end).flatMap((line) => ITEM.exec(line)?.[1] ?? []);
};

/** The level of the heading `line`, or Infinity when it is no heading. */
const headingLevel = (line: string): number =>
	HEADING.exec(line)?.[1]?.length ?? Number.POSITIVE_INFINITY;

/** One predicted entry: a file path, or a folder or glob pattern. */
export type Entry = { readonly path: RepoPath; readonly pattern: boolean };

const outside = (given: GivenPath) =>
	new Error(`path is outside the repository: ${given}`);

/** `given` as a path from `root`: `/`-separated, no leading `./`; throws when it
    leaves the repository or names nothing in it. */
const repoPath = (given: GivenPath, root: AbsPath): RepoPath => {
	const path = posix.normalize(fromRoot(given, root).replace(/^(?:\.\/)+/, ""));
	if (/^\.\.(?:\/|$)/.test(path)) throw outside(given);
	if (/^\.?\/?$/.test(path))
		throw new Error(
			`path names the repository root, not a path in it: ${given}`,
		);
	return path;
};

/** `given` `/`-separated, an absolute one made relative to `root` (keeping a trailing
    `/`); throws when an absolute one is on another drive. */
const fromRoot = (given: GivenPath, root: AbsPath): string => {
	const slashed = given.replaceAll("\\", "/");
	if (!isAbsolute(slashed)) return slashed;
	const rel = relative(root, realPosix(slashed)).replaceAll("\\", "/");
	if (isAbsolute(rel)) throw outside(given);
	return slashed.endsWith("/") ? `${rel}/` : rel;
};

export type Predicted = {
	readonly entries: readonly Entry[];
	/** File paths not tracked at the revision. */
	readonly fresh: readonly RepoPath[];
};

/** The deduplicated entries of `given` from `root` and which file paths are new, with
    `tracked` the files at the revision. */
export const predictedPaths = (
	given: readonly GivenPath[],
	root: AbsPath,
	tracked: readonly RepoPath[],
	caseless: boolean,
): Predicted => {
	const key = caseless
		? (path: string) => path.toLowerCase()
		: (path: string) => path;
	const trackedBy = new Map(tracked.map((path) => [key(path), path]));
	/** `raw` as an entry: a file spelled as git tracks it when it does. */
	const entryOf = (raw: RepoPath): Entry =>
		PATTERN.test(raw)
			? { path: raw, pattern: true }
			: { path: trackedBy.get(key(raw)) ?? raw, pattern: false };
	const byKey = new Map<string, Entry>();
	for (const entry of given.map((one) => entryOf(repoPath(one, root))))
		if (!byKey.has(key(entry.path))) byKey.set(key(entry.path), entry);
	const entries = [...byKey.values()];
	const fresh = entries
		.filter((e) => !e.pattern && !trackedBy.has(key(e.path)))
		.map((e) => e.path);
	return { entries, fresh };
};
