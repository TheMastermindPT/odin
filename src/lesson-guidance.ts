// lesson-guidance.ts: where an active Defect Memory lesson's note lives, and how a
// guidance file is read for it (Graduate-to-Rule S2, R5).
//   - The guidance file comes from `.odin/config.json` `guidance.mode`: inline (the
//     default) `<folder>/AGENTS.md`, the root `AGENTS.md` for `.`; shadow
//     `.odin/guidance/<folder>/architecture.md`, `.odin/guidance/architecture.md` for `.`
//     (the paths hooks/inject-guidance.mjs reads).
//   - A note is the marker `<!-- odin-lesson: <id> -->` inside a CLOSED
//     `<important if="...">` ... `</important>` block, each tag alone on its line. A
//     marker outside every block, inside a block never closed, or inside a code fence
//     does not count.
//   - The budget (skills/annotate/SKILL.md, Step 5) counts the non-blank lines outside
//     closed blocks; the tags themselves never count, and an unclosed block counts as
//     normal lines, its open tag included. Tags inside a code fence are text, so a doc
//     example opens no block.
//   - A link on the way to a guidance file is refused (link-check.mjs); a file that is
//     not there reads as null, any other read failure throws.
//
// Importable: guidancePathOf, readGuidance, scanGuidance, GUIDANCE_BUDGET.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { refuseLinks } from "../skills/_shared/link-check.mjs";
import type { GuidanceMode } from "../skills/_shared/odin-config.mjs";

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

/** null for a file that is not there; throws for any other read failure. */
const missingOrThrow = (path: RepoPath, error: unknown): null => {
	const code = (error as NodeJS.ErrnoException).code;
	if (code === "ENOENT") return null;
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
const FENCE = /^(`{3,}|~{3,})/;

/** One guidance file, read: the lessons with a note, and its non-conditional lines. */
export type GuidanceScan = {
	readonly notes: ReadonlySet<LessonId>;
	readonly lines: number;
};

/** An open block: its non-blank lines (open tag included) and the markers in it. */
type Block = { count: number; readonly markers: LessonId[] };

/** The walk's state: the open fence's marker, the open block, and the tallies. */
type Walk = {
	fence: string | null;
	block: Block | null;
	lines: number;
	readonly notes: Set<LessonId>;
};

/** True when the fence `marker` closes the `open` one: the same character, as long. */
const closesFence = (open: string, marker: string): boolean =>
	marker[0] === open[0] && marker.length >= open.length;

/** The fence `line` closes or opens, given the open one: the new open fence. */
const fenceAfter = (open: string | null, line: string): string | null => {
	const marker = FENCE.exec(line)?.[1];
	if (marker === undefined) return open;
	if (open === null) return marker;
	return closesFence(open, marker) ? null : open;
};

const markersIn = (line: string): LessonId[] =>
	[...line.matchAll(MARKER)].map((match) => match[1] as LessonId);

/** Counts one non-blank `line` that is no tag, into the open block or the budget. */
const count = (walk: Walk, line: string, inFence: boolean): void => {
	if (line === "") return;
	const { block } = walk;
	if (block === null) walk.lines += 1;
	else {
		block.count += 1;
		if (!inFence) block.markers.push(...markersIn(line));
	}
};

/** True when `line` is an open tag that opens a block: none open, outside a fence. */
const opens = (walk: Walk, line: string): boolean =>
	walk.fence === null && walk.block === null && OPEN.test(line);

/** True when `line` closes the open block, outside a fence. */
const closes = (walk: Walk, line: string): boolean =>
	walk.fence === null && walk.block !== null && line === CLOSE;

/** Closes the open block: its markers become notes. */
const closeBlock = (walk: Walk): void => {
	for (const id of walk.block?.markers ?? []) walk.notes.add(id);
	walk.block = null;
};

const step = (walk: Walk, raw: string): void => {
	const line = raw.trim();
	if (opens(walk, line)) walk.block = { count: 1, markers: [] };
	else if (closes(walk, line)) closeBlock(walk);
	else {
		const inFence = walk.fence !== null;
		walk.fence = fenceAfter(walk.fence, line);
		count(walk, line, inFence || walk.fence !== null);
	}
};

/** The notes and the non-conditional line count of the guidance `text`. */
export const scanGuidance = (text: GuidanceText): GuidanceScan => {
	const walk: Walk = { fence: null, block: null, lines: 0, notes: new Set() };
	for (const raw of text.split("\n")) step(walk, raw);
	const unclosed = walk.block?.count ?? 0;
	return { notes: walk.notes, lines: walk.lines + unclosed };
};
