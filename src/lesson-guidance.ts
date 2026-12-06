// lesson-guidance.ts: where an active Defect Memory lesson's note lives, and how a
// guidance file is read for it (Graduate-to-Rule S2, R5).
//   - The guidance file comes from `.odin/config.json` `guidance.mode`: inline (the
//     default) `<folder>/AGENTS.md`, the root `AGENTS.md` for `.`; shadow
//     `.odin/guidance/<folder>/architecture.md`, `.odin/guidance/architecture.md` for `.`
//     (the paths hooks/inject-guidance.mjs reads).
//   - A note is the marker `<!-- odin-lesson: <id> -->` inside a CLOSED
//     `<important if="...">` ... `</important>` block, each tag alone on its line. A
//     marker outside every block, inside a block never closed, or inside a code fence
//     does not count. An open tag while a block is open ends that block as unclosed
//     and opens a fresh one, so a later close closes the fresh block; a close tag
//     outside every block is one normal line.
//   - The budget (skills/annotate/SKILL.md, Step 5) counts the non-blank lines outside
//     closed blocks; the tags themselves never count, and an unclosed block counts as
//     normal lines, its open tag included. Code fences are found by fences.mjs (the
//     single owner of fence parsing); tags inside a fence are text, so a doc example
//     opens no block.
//   - A link on the way to a guidance file is refused (link-check.mjs); a file that is
//     not there (ENOENT, or ENOTDIR when the folder is a file) reads as null, any other
//     read failure throws.
//
// Importable: guidancePathOf, readGuidance, scanGuidance, GUIDANCE_BUDGET.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { refuseLinks } from "../skills/_shared/link-check.mjs";
import type { GuidanceMode } from "../skills/_shared/odin-config.mjs";
import { fencedIndexes } from "./markdown.ts";

/** The most non-conditional lines a subfolder guidance file may hold. */
export const GUIDANCE_BUDGET = 100;

/** A working-tree folder: the repository root. */
type Root = string;
/** A `/`-separated path from the repository root. */
type RepoPath = string;
/** A lesson folder: `.` or a folder path from the root. */
type Folder = string;
type LessonId = string;
type GuidanceText = string;

const SHADOW_ROOT = ".odin/guidance";

/** The guidance file of `folder` in `mode`. */
export const guidancePathOf = (
	folder: Folder,
	mode: GuidanceMode,
): RepoPath => {
	const prefix = folder === "." ? "" : `${folder}/`;
	return mode === "shadow"
		? `${SHADOW_ROOT}/${prefix}architecture.md`
		: `${prefix}AGENTS.md`;
};

/** The read failures that mean "not there": a file where a folder of the path should
    be is ENOTDIR on POSIX and ENOENT on Windows (link-check.mjs, inject-guidance.mjs). */
const MISSING = new Set(["ENOENT", "ENOTDIR"]);

/** null for a file that is not there; throws for any other read failure. */
const missingOrThrow = (path: RepoPath, error: unknown): null => {
	const code = (error as NodeJS.ErrnoException).code;
	if (MISSING.has(code ?? "")) return null;
	throw new Error(`${path}: cannot be read (${code ?? error})`);
};

/** The text of the guidance file at `path`, or null when it is not there. Throws when
    a link is on the way, or the file cannot be read. */
export const readGuidance = (
	root: Root,
	path: RepoPath,
): GuidanceText | null => {
	refuseLinks(root, path);
	try {
		return readFileSync(join(root, ...path.split("/")), "utf-8");
	} catch (error) {
		return missingOrThrow(path, error);
	}
};

const OPEN = /^<important if="[^"]+">$/;
const CLOSE = "</important>";
const MARKER = /<!--\s*odin-lesson:\s*([A-Za-z0-9][A-Za-z0-9._-]{0,63})\s*-->/g;

/** One guidance file, read: the lessons with a note, and its non-conditional lines. */
export type GuidanceScan = {
	readonly notes: ReadonlySet<LessonId>;
	readonly lines: number;
};

/** An open block: its non-blank lines (open tag included) and the markers in it. */
type Block = { count: number; readonly markers: LessonId[] };

/** The walk's state: the open block and the tallies. */
type Walk = {
	block: Block | null;
	lines: number;
	readonly notes: Set<LessonId>;
};

/** One line of the text: trimmed, and whether a code fence holds it (fences.mjs). */
type Line = { readonly text: string; readonly fenced: boolean };

const markersIn = (line: string): LessonId[] =>
	[...line.matchAll(MARKER)].map((match) => match[1] as LessonId);

/** Counts one non-blank `line` that is no tag, into the open block or the budget. */
const count = (walk: Walk, line: Line): void => {
	if (line.text === "") return;
	const { block } = walk;
	if (block === null) walk.lines += 1;
	else {
		block.count += 1;
		if (!line.fenced) block.markers.push(...markersIn(line.text));
	}
};

/** True when `line` opens a block: an open tag outside a fence. */
const opens = (line: Line): boolean => !line.fenced && OPEN.test(line.text);

/** True when `line` closes the open block: the close tag outside a fence. */
const closes = (walk: Walk, line: Line): boolean =>
	!line.fenced && walk.block !== null && line.text === CLOSE;

/** Closes the open block: its markers become notes. */
const closeBlock = (walk: Walk): void => {
	for (const id of walk.block?.markers ?? []) walk.notes.add(id);
	walk.block = null;
};

/** Ends the open block, if any, as unclosed: its lines join the budget, its markers
    are dropped. */
const abandonBlock = (walk: Walk): void => {
	walk.lines += walk.block?.count ?? 0;
	walk.block = null;
};

/** Opens a fresh block; a block still open is ended as unclosed first. */
const openBlock = (walk: Walk): void => {
	abandonBlock(walk);
	walk.block = { count: 1, markers: [] };
};

const step = (walk: Walk, line: Line): void => {
	if (opens(line)) openBlock(walk);
	else if (closes(walk, line)) closeBlock(walk);
	else count(walk, line);
};

/** The notes and the non-conditional line count of the guidance `text`. Fences are
    found by fences.mjs first; tags and markers are read on unfenced lines only. */
export const scanGuidance = (text: GuidanceText): GuidanceScan => {
	const fenced = fencedIndexes(text);
	const walk: Walk = { block: null, lines: 0, notes: new Set() };
	text.split("\n").forEach((raw, i) => {
		step(walk, { text: raw.trim(), fenced: fenced.has(i) });
	});
	abandonBlock(walk);
	return { notes: walk.notes, lines: walk.lines };
};
