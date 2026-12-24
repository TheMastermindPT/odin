// asks.mjs: the questions to the developer, and when one has ended. The cycle hook
// (hooks/record-cycle-event.mjs) stores one marker per question in
// `<git-common-dir>/odin/asks/*.json`, with its time, asker, worktree and what it asks
// (headers and hashes, for src/run-panels.ts), when it is asked, and removes it when it is answered. A question that was dismissed, or whose
// session was stopped, leaves its marker, so a marker alone does not say "open".
//
// The asker is a session's main conversation, or one of its subagents (`agent_id`): a
// fork may ask too, and runs on beside the main conversation. Only the asker ends its
// question, by what it did itself afterwards:
//   - an `edit` or a `stage` cycle record of that asker in the question's worktree
//     (openAsks, endedMarkers);
//   - the end of that asker's turn, in any worktree: the question blocks the turn, so a
//     turn that ended has none (hooks/end-asks.mjs removes the markers: askerMarkers).
//     A `/clear` ends the main conversation's questions the same way, but not a
//     subagent's, since nothing says whether that one survives it.
// Every other fact says nothing about it, so the question stays open: another asker's
// work in the same worktree, of the same session or not; a `brief`, `dispatch` or
// `agent-done`; a `decision`, since one message may ask two questions; any record, when
// the marker names no session; and its age. Whether a session or a subagent still lives
// is in no file odin can rely on (a stopped background session can be opened again,
// question and all), so an abandoned question stays open: the age, the asker and the
// marker's path let a person tell.
//
// Importable: openAsks, sessionAsks, endedMarkers, askerMarkers.

import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, parse } from "node:path";
import { DETACHED, readWorktreeCycles } from "./cycles.mjs";
import { realPosix } from "./real-path.mjs";

const messageOf = (error) =>
	error instanceof Error ? error.message : String(error);

const isThere = (path) =>
	lstatSync(path, { throwIfNoEntry: false }) !== undefined;

const sameWorktree = (a, b) =>
	process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** A marker's ask time (ms): the hook stores epoch ms; an ISO time is read too. */
const askedMs = (at) =>
	typeof at === "number" || typeof at === "string"
		? new Date(at).getTime()
		: Number.NaN;

/** A stored name: null for none (absent, null or empty), undefined for no text. */
const nameOf = (value) => {
	if ((value ?? "") === "") return null;
	return typeof value === "string" ? value : undefined;
};

/** Why a question with these fields cannot be told, or null. */
const askProblem = ({ at, session, agent }) => {
	if (Number.isNaN(at)) return "no ask time";
	if (session === undefined) return "its session_id is no text";
	return agent === undefined ? "its agent_id is no text" : null;
};

/** What the marker `stored` says was asked; none for one that does not say. */
const askedOf = (stored) =>
	Array.isArray(stored?.questions)
		? stored.questions.map((one) => ({
				header: nameOf(one?.header) ?? null,
				question_sha256: nameOf(one?.question_sha256) ?? null,
			}))
		: [];

/** The marker `stored` in `file`: `{ at, session, agent, worktree, branch, questions,
    marker }` (`agent` null for the main conversation; `worktree` as stored, null for
    none: it is no worktree's question), or `{ problem }`. */
const markerOf = (stored, file) => {
	const asked = {
		at: askedMs(stored?.at),
		session: nameOf(stored?.session_id),
		agent: nameOf(stored?.agent_id),
	};
	const worktree = nameOf(stored?.worktree) ?? null;
	const problem = worktree === null ? null : askProblem(asked);
	if (problem !== null) return { problem };
	return {
		...asked,
		worktree,
		branch: nameOf(stored?.branch) ?? null,
		questions: askedOf(stored),
		marker: file.replaceAll("\\", "/"),
	};
};

/** One marker file, `{ problem }`, or null when it was removed since it was listed. */
const readMarker = (file) => {
	try {
		return markerOf(JSON.parse(readFileSync(file, "utf-8")), file);
	} catch (error) {
		if (error?.code === "ENOENT" && !isThere(file)) return null;
		return { problem: messageOf(error) };
	}
};

/** Every marker of the repository, `{ markers, diagnostics }`: what could not be read
    is a diagnostic, never skipped quietly. */
const readMarkers = (commonDir) => {
	const dir = join(commonDir, "odin", "asks");
	const markers = [];
	const diagnostics = [];
	let names;
	try {
		names = isThere(dir) ? readdirSync(dir) : [];
	} catch (error) {
		return {
			markers,
			diagnostics: [`ask markers unreadable: ${messageOf(error)}`],
		};
	}
	for (const name of names.filter((n) => n.endsWith(".json"))) {
		const marker = readMarker(join(dir, name));
		if (marker?.problem)
			diagnostics.push(
				`ask marker ${basename(name)} unreadable: ${marker.problem}`,
			);
		else if (marker !== null) markers.push(marker);
	}
	return { markers, diagnostics };
};

const OWN_WORK = new Set(["edit", "stage"]);

/** True when the question is of `session`'s subagent `agent`, or of its main conversation
    for a null `agent`. */
const isOf = (ask, session, agent) =>
	typeof ask.session === "string" &&
	ask.session === session &&
	ask.agent === agent;

/** True when the cycle record `rec` shows that the question `ask` has ended. */
const ends = (rec, ask) =>
	OWN_WORK.has(rec.event) &&
	isOf(ask, rec.session, nameOf(rec.agent_id)) &&
	Date.parse(String(rec.time)) > ask.at;

const isEnded = (ask, records) => records.some((rec) => ends(rec, ask));

/** The questions open in the worktree, newest first. When its cycle log cannot be read,
    `untold` says why and `asks` holds every question stored for it. */
export function openAsks({ worktree, branch, commonDir }) {
	const { markers, diagnostics } = readMarkers(commonDir);
	const asks = markers
		.filter(
			(m) =>
				m.worktree !== null && sameWorktree(realPosix(m.worktree), worktree),
		)
		.sort((a, b) => b.at - a.at);
	if (asks.length === 0) return { asks, untold: null, diagnostics };
	try {
		const own = branch === DETACHED ? null : branch;
		const { records } = readWorktreeCycles(commonDir, worktree, own);
		const open = asks.filter((ask) => !isEnded(ask, records));
		return { asks: open, untold: null, diagnostics };
	} catch (error) {
		const untold = `cycle log unreadable: ${messageOf(error)}`;
		return { asks, untold, diagnostics: [...diagnostics, untold] };
	}
}

/** True when `path` names a drive (or share) on Windows, or starts with `/` elsewhere:
    Windows and WSL share a repository and cannot see each other's folders. */
const isOwnPath = (path) =>
	isAbsolute(path) &&
	(process.platform !== "win32" || parse(path).root.length > 1);

/** True when the worktree folder was removed: its path is this system's, the folder is
    not there and the one it stood in is. Anything less certain counts as there. */
const isRemoved = (worktree) => {
	try {
		return (
			isOwnPath(worktree) && isThere(dirname(worktree)) && !isThere(worktree)
		);
	} catch {
		return false;
	}
};

/** True when the question has ended, or its worktree is gone; throws when its cycle log
    cannot be read. */
const isOverOrThrow = (commonDir, ask) => {
	if (ask.worktree === null) return false;
	if (isRemoved(ask.worktree)) return true;
	const worktree = realPosix(ask.worktree);
	const { records } = readWorktreeCycles(commonDir, worktree, ask.branch);
	return isEnded(ask, records);
};

/** The same, where a question that cannot be told is not over: openAsks says why, and
    nothing is deleted. */
const isOver = (commonDir, ask) => {
	try {
		return isOverOrThrow(commonDir, ask);
	} catch {
		return false;
	}
};

/** `{ asks, untold }`: the open questions of a session and of its subagents, in every
    worktree; `sessions` holds every id it had. `untold` says why they cannot be told
    (any marker that cannot be read may be one of them), or is null. */
export const sessionAsks = (commonDir, sessions) => {
	const { markers, diagnostics } = readMarkers(commonDir);
	const own = markers.filter((ask) => sessions.has(ask.session));
	const [unread] = diagnostics;
	if (unread !== undefined) return { asks: own, untold: unread };
	try {
		const asks = own.filter((ask) => !isOverOrThrow(commonDir, ask));
		return { asks, untold: null };
	} catch (error) {
		return { asks: own, untold: `cycle log unreadable: ${messageOf(error)}` };
	}
};

/** The marker files, in every worktree, of questions that ended or whose worktree is
    gone. */
export const endedMarkers = (commonDir) =>
	readMarkers(commonDir)
		.markers.filter((ask) => isOver(commonDir, ask))
		.map((ask) => ask.marker);

/** `{ files, diagnostics }`: the marker files of the questions that `session`'s subagent
    `agent` asked (its main conversation for a null `agent`), in every worktree, and what
    could not be read. */
export const askerMarkers = (commonDir, { session, agent }) => {
	const { markers, diagnostics } = readMarkers(commonDir);
	const own = markers.filter((ask) => isOf(ask, session, agent));
	return { files: own.map((ask) => ask.marker), diagnostics };
};
