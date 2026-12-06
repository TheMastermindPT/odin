// inject-guidance.mjs — PostToolUse hook (Read, Edit, Write, MultiEdit, NotebookEdit)
// that, when `.odin/config.json` sets guidance.mode "shadow", tells Claude the shadow
// guidance of the file just touched: `.odin/guidance/<folder>/architecture.md` for each
// folder from the repository root down to the file's folder, the ones that exist. Each
// is told once per Claude session and agent (_guidance-seen.mjs); guidance-reset.mjs
// forgets them at a compaction, so they are told again.
//
//   fast path   pure fs, never git: walk up from the file (`tool_input.file_path`,
//               `notebook_path` for NotebookEdit; else the event's cwd) to the folder
//               holding `.git`, read its config; no config or not shadow: exit silent
//   shadow on   the file's real path must be inside the repository (a link out of it
//               is skipped) and not inside `.odin/guidance/`; each guidance file is cut
//               to FILE_MAX bytes on a line boundary (`\n…cut`), and one call tells at
//               most CALL_MAX bytes. A file left out by that cap is not marked seen, so
//               the next touch tells it. Every guidance file's real path must be inside
//               the repository: one reached through a link out of it (the file, or a
//               linked `.odin`, `.odin/guidance` or middle folder) is never read and is
//               named in a note. A file where a guidance folder should be (POSIX
//               ENOTDIR) reads as no guidance there.
//
// Degrade (degrade-distinguishes-broken): a broken config, a guidance link to a missing
// file, markers that cannot be read or written, an event that is not a JSON object, or
// an internal error each fail open, never blocking the tool, with an `[odin-hook]` note
// in the one message.
//
// Importable: guidanceText, cutToBytes.

import { lstatSync, readFileSync, statSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { isMain } from "../skills/_shared/is-main.mjs";
import {
	loadOdinConfig,
	OdinConfigError,
} from "../skills/_shared/odin-config.mjs";
import { realPath, realPosix } from "../skills/_shared/real-path.mjs";
import {
	commonDirOf,
	eventCwd,
	isSeen,
	markSeen,
	repoRootOf,
	seenMarker,
} from "./_guidance-seen.mjs";
import { sanitizeForContext, tellClaude } from "./_shared.mjs";

const SHADOW_ROOT = ".odin/guidance";
const SHADOW_NAME = "architecture.md";
const FILE_MAX = 4096;
const CALL_MAX = 16_384;
const CUT = "\n…cut";
// Room kept in a call for the note a failed marker write adds after the files are chosen.
const NOTE_ROOM = 300;
const SEPARATOR = "\n\n";

const NOT_INJECTED = "[odin-hook] guidance not injected: ";
const note = (prefix, why) => `${prefix}${sanitizeForContext(why)}`;

const bytes = (text) => Buffer.byteLength(text, "utf-8");

/** `text` cut to at most `max` UTF-8 bytes: at the last line break that fits, else at a
    character boundary, followed by `\n…cut`; unchanged when it fits. */
export const cutToBytes = (text, max = FILE_MAX) => {
	const buf = Buffer.from(text, "utf-8");
	if (buf.length <= max) return text;
	let end = buf.lastIndexOf(0x0a, max);
	if (end <= 0) {
		end = max;
		while (end > 0 && (buf[end] & 0xc0) === 0x80) end--;
	}
	return `${buf.subarray(0, end).toString("utf-8")}${CUT}`;
};

/** The file the event touched, absolute, or null when it names none. */
const touchedFile = (event, cwd) => {
	const input = event.tool_input ?? {};
	const path =
		event.tool_name === "NotebookEdit" ? input.notebook_path : input.file_path;
	return typeof path === "string" && path !== "" ? resolve(cwd, path) : null;
};

/** True when `rel` (from path.relative) leaves its base or is the base itself. */
const leavesBase = (rel) =>
	rel === "" || isAbsolute(rel) || /^\.\.(?:[\\/]|$)/.test(rel);

/** The real path of `abs` from the real `root`, `/`-separated, or null outside it. */
const insidePath = (root, abs) => {
	const rel = relative(root, realPosix(abs));
	return leavesBase(rel) ? null : rel.replaceAll("\\", "/");
};

/** The guidance paths for the folders from the root down to `rel`'s folder. */
const guidancePaths = (rel) => {
	const folders = rel.split("/").slice(0, -1);
	return [
		`${SHADOW_ROOT}/${SHADOW_NAME}`,
		...folders.map(
			(_, i) =>
				`${SHADOW_ROOT}/${folders.slice(0, i + 1).join("/")}/${SHADOW_NAME}`,
		),
	];
};

/** lstat of `path`, or undefined when it is not there. A file where a folder of the
    path should be reads as not there: POSIX says ENOTDIR, Windows "no entry". */
const entryOf = (path) => {
	try {
		return lstatSync(path, { throwIfNoEntry: false });
	} catch (error) {
		if (error?.code === "ENOTDIR") return undefined;
		throw error;
	}
};

/** Why the guidance at `path` (absolute) cannot be read, undefined when it can, null
    when it is not there. Its real path must be inside `root`, whether the link is the
    file itself or any folder above it (`.odin`, `.odin/guidance`, a middle folder). */
const unreadable = (root, path) => {
	const link = entryOf(path);
	if (link === undefined) return null;
	const target = link.isSymbolicLink()
		? statSync(path, { throwIfNoEntry: false })
		: link;
	if (target === undefined) return "is a link to a missing file";
	if (insidePath(root, path) === null)
		return "is reached through a link out of the repository";
	return target.isFile() ? undefined : "is not a file";
};

/** The guidance files of `rel` that exist: `{ files: [{ rel, text }], notes }`. */
const existingGuidance = (root, rel) => {
	const files = [];
	const notes = [];
	for (const path of guidancePaths(rel)) {
		const abs = join(root, path);
		const why = unreadable(root, abs);
		if (why === null) continue;
		if (why === undefined)
			files.push({ rel: path, text: readFileSync(abs, "utf-8") });
		else notes.push(note("[odin-hook] guidance skipped: ", `${path} ${why}`));
	}
	return { files, notes };
};

/** The sections that fit in `budget` bytes, in order, stopping at the first that does
    not: `[{ rel, section }]`. */
const fitting = (files, budget) => {
	const chosen = [];
	let used = 0;
	for (const file of files) {
		const section = `[odin guidance] ${file.rel}\n${cutToBytes(file.text)}`;
		const cost = bytes(section) + (chosen.length === 0 ? 0 : SEPARATOR.length);
		if (used + cost > budget) break;
		chosen.push({ rel: file.rel, section });
		used += cost;
	}
	return chosen;
};

/** True when `rel` is no file to tell guidance for: outside the repository, or the
    guidance tree itself. */
const isSkipped = (rel) =>
	rel === null || rel === SHADOW_ROOT || rel.startsWith(`${SHADOW_ROOT}/`);

const textOf = (id) => (typeof id === "string" ? id : "");

/** `{ common, who }` for the markers of this event in the repository at `root`, or
    `{ problem }` naming why there can be none. */
const markerScope = (root, event) => {
	const sessionId = textOf(event.session_id);
	if (sessionId === "") return { problem: "the hook event has no session_id" };
	const { common, problem } = commonDirOf(root);
	if (problem) return { problem };
	return { common, who: { sessionId, agentId: textOf(event.agent_id) } };
};

/** The message for a file at `rel` inside the shadow-mode repository at `root`. */
const shadowMessage = (root, rel, event) => {
	if (isSkipped(rel)) return "";
	const { files, notes } = existingGuidance(root, rel);
	if (files.length === 0) return notes.join(SEPARATOR);
	const { common, who, problem } = markerScope(root, event);
	if (problem) return [...notes, note(NOT_INJECTED, problem)].join(SEPARATOR);
	const { sessionId } = who;
	const unseen = files.filter(
		(file) => !isSeen(seenMarker(common, who, file.rel)),
	);
	const noteBytes = bytes(notes.join(SEPARATOR)) + SEPARATOR.length;
	const chosen = fitting(unseen, CALL_MAX - NOTE_ROOM - noteBytes);
	const failed = markSeen(
		common,
		sessionId,
		chosen.map((file) => seenMarker(common, who, file.rel)),
	);
	const tail = failed ? [note("[odin-hook] guidance ", failed)] : [];
	return [...chosen.map((file) => file.section), ...notes, ...tail].join(
		SEPARATOR,
	);
};

/** `{ mode }` of the repository at `root`, or `{ said }` for a broken config. */
const guidanceMode = (root) => {
	try {
		return { mode: loadOdinConfig(root).guidance.mode };
	} catch (error) {
		if (!(error instanceof OdinConfigError)) throw error;
		return { said: note(NOT_INJECTED, error.message) };
	}
};

/** What the hook tells Claude for `event` ("" for nothing). Throws on an internal
    error. */
export const guidanceText = (event) => {
	if (typeof event !== "object" || event === null)
		return note(NOT_INJECTED, "the hook event is not a JSON object");
	const cwd = eventCwd(event);
	const file = touchedFile(event, cwd);
	const root = repoRootOf(file ?? cwd);
	if (root === null) return "";
	const { mode, said } = guidanceMode(root);
	if (said !== undefined) return said;
	if (mode !== "shadow" || file === null) return "";
	const realRoot = realPath(root);
	return shadowMessage(realRoot, insidePath(realRoot, file), event);
};

/** guidanceText, failing open: an internal error is a note, never a blocked tool. */
const safeText = (event) => {
	try {
		return guidanceText(event);
	} catch (error) {
		return note(
			NOT_INJECTED,
			`the injector broke (${error?.message ?? error})`,
		);
	}
};

/** What the hook tells Claude for the event on stdin: a note when it is not JSON
    (a broken invocation never reads as "nothing to tell"). */
const hookText = () => {
	let event;
	try {
		event = JSON.parse(readFileSync(0, "utf-8"));
	} catch {
		return note(NOT_INJECTED, "the hook event is not valid JSON");
	}
	return safeText(event);
};

// Returns normally (no process.exit), so the pending stdout write is never dropped.
if (isMain(import.meta.url)) tellClaude("PostToolUse", hookText());
