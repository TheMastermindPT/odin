// _guidance-seen.mjs — where inject-guidance.mjs remembers which shadow guidance files
// it already told Claude, and how guidance-reset.mjs forgets them. Pure `fs`: it never
// runs git, since the injector runs after every Read.
//
//   <git-common-dir>/odin/guidance-seen/<sha(session_id)>/<sha(agent_id || "main")>/<sha(relPath)>
//
// One empty marker file per guidance file (its path from the repository root), per
// agent, per Claude session; only hashes reach a path, never an id or a name. The
// common dir comes from the `.git` entry at the repository root: a folder is itself the
// common dir; a file (a linked worktree or submodule) names its `gitdir:`, whose
// `commondir` file, when there is one, names the common dir; a `.git` that is a link is
// refused, never followed. Writing a marker sweeps the session folders older than
// PRUNE_AFTER_MS.
//
// Containment (a planted tree must never reach outside its git dir): safeSeenRoot
// refuses to write or delete anything unless the common dir holds a regular HEAD file
// and none of `<common>`, `<common>/odin`, `<common>/odin/guidance-seen` is a symlink
// or junction; markSeen also refuses a session folder, an agent folder or a marker that
// is a link, and then writes none of the markers. The sweep deletes
// only a real folder (not a link) whose name is a 32-hex session hash; anything else
// there is left alone. A sweep that fails after the markers were written says so; it
// never reads as "not written".
//
// Importable: eventCwd, repoRootOf, commonDirOf, safeSeenRoot, sessionSeenDir, seenMarker,
// isSeen, markSeen, forgetSession.

import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { linkProblem } from "../skills/_shared/link-check.mjs";

const PRUNE_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

const sha = (text) =>
	createHash("sha256").update(text).digest("hex").slice(0, 32);

/** Whether `dir` holds a `.git` entry. A `dir` that is a file (the walk starts at the
    touched file itself) reads as none: POSIX answers ENOTDIR there, where Windows
    answers "no entry". */
const hasGit = (dir) => {
	try {
		return (
			lstatSync(join(dir, ".git"), { throwIfNoEntry: false }) !== undefined
		);
	} catch (error) {
		if (error?.code === "ENOTDIR") return false;
		throw error;
	}
};

/** The folder a hook event is about: its `cwd` when that is a non-empty string, else
    the hook's own working folder. inject-guidance and guidance-reset both start their
    repository walk here, so one event names one repository for both. */
export const eventCwd = (event) =>
	typeof event?.cwd === "string" && event.cwd !== ""
		? event.cwd
		: process.cwd();

/** The nearest folder at or above `start` (absolute) holding a `.git` folder or file,
    or null when none does. `start` need not exist (a file about to be written). */
export function repoRootOf(start) {
	let dir = resolve(start);
	for (;;) {
		if (hasGit(dir)) return dir;
		const parent = dirname(dir);
		if (parent === dir) return null;
		dir = parent;
	}
}

const GITDIR_LINE = /^gitdir:\s*(.+?)\s*$/m;

/** The git common dir of the repository whose top folder is `root`: `{ common }`, or
    `{ problem }` when its `.git` is a link (never followed) or its `.git` file cannot
    be read. */
export function commonDirOf(root) {
	const dotGit = join(root, ".git");
	try {
		const entry = lstatSync(dotGit);
		if (entry.isSymbolicLink())
			return { problem: `${dotGit} is a link, never followed` };
		if (entry.isDirectory()) return { common: dotGit };
		const named = readFileSync(dotGit, "utf-8").match(GITDIR_LINE)?.[1];
		if (named === undefined) return { problem: `${dotGit} names no gitdir` };
		const gitdir = resolve(root, named);
		const commondir = join(gitdir, "commondir");
		if (!existsSync(commondir)) return { common: gitdir };
		const shared = readFileSync(commondir, "utf-8").trim();
		return { common: isAbsolute(shared) ? shared : resolve(gitdir, shared) };
	} catch (error) {
		return { problem: `cannot read ${dotGit} (${error?.code ?? error})` };
	}
}

const seenRoot = (common) => join(common, "odin", "guidance-seen");

/** The folder of one session's markers. */
export const sessionSeenDir = (common, sessionId) =>
	join(seenRoot(common), sha(sessionId));

/** The marker of guidance file `relPath` for `agentId` (main when empty) in a session. */
export const seenMarker = (common, { sessionId, agentId }, relPath) =>
	join(sessionSeenDir(common, sessionId), sha(agentId || "main"), sha(relPath));

/** True when the marker is there. */
export const isSeen = (marker) => {
	try {
		return lstatSync(marker, { throwIfNoEntry: false }) !== undefined;
	} catch (error) {
		// A seen-marks path blocked by a file: POSIX says ENOTDIR, Windows "no entry".
		// Not seen either way; markSeen then reports why it cannot write.
		if (error?.code === "ENOTDIR") return false;
		throw error;
	}
};

const SESSION_NAME = /^[0-9a-f]{32}$/;

const codeOf = (error) => error?.code ?? error?.message ?? error;

/** The seen-marks folder of `common` when it is safe to write or delete under:
    `{ root }`, or `{ problem }`. Safe means `common` looks like a git dir (a regular
    HEAD file in it) and none of `common`, `common/odin`, `common/odin/guidance-seen`
    is a link, so nothing under it can reach a folder outside the git dir. */
export function safeSeenRoot(common) {
	const root = seenRoot(common);
	try {
		for (const path of [common, join(common, "odin"), root]) {
			const problem = linkProblem(path);
			if (problem) return { problem };
		}
		if (!lstatSync(join(common, "HEAD"), { throwIfNoEntry: false })?.isFile())
			return { problem: `${common} holds no HEAD file, so it is no git dir` };
		return { root };
	} catch (error) {
		return { problem: `cannot check ${root} (${codeOf(error)})` };
	}
}

/** True when `path` is an old session folder: a real folder (not a link) named like
    a session hash, untouched for PRUNE_AFTER_MS. */
const isStaleSession = (path, name, now) => {
	if (!SESSION_NAME.test(name)) return false;
	const entry = lstatSync(path);
	return (
		entry.isDirectory() &&
		!entry.isSymbolicLink() &&
		now - entry.mtimeMs > PRUNE_AFTER_MS
	);
};

/** Deletes the session folders under `root` older than PRUNE_AFTER_MS; anything else
    there is left alone, and one it cannot read or delete is left for the next write. */
function prune(root, keep) {
	const now = Date.now();
	for (const name of readdirSync(root)) {
		const path = join(root, name);
		if (path === keep) continue;
		try {
			if (isStaleSession(path, name, now))
				rmSync(path, { recursive: true, force: true });
		} catch {
			// Best effort: a stale folder only costs a few empty files.
		}
	}
}

/** Touches the session folder so it is not swept while in use and sweeps old
    sessions: null, or why that failed. */
function touchAndSweep(root, session) {
	try {
		const now = new Date();
		utimesSync(session, now, now);
		prune(root, session);
		return null;
	} catch (error) {
		return `seen-marks written, but the sweep of old sessions under ${root} failed (${codeOf(error)})`;
	}
}

/** Why an agent folder or a marker of `markers` is a link, or null. Checked for
    every marker before any is written, so one planted link stops them all. */
const belowSessionLink = (markers) => {
	for (const path of new Set(markers.flatMap((m) => [dirname(m), m]))) {
		const problem = linkProblem(path);
		if (problem) return problem;
	}
	return null;
};

/** Writes `markers` (all in one session folder), then touches that folder and sweeps
    old sessions: null, or a problem that says whether the markers were written.
    Nothing is written when the seen-marks folder is not safe (safeSeenRoot) or
    when the session folder, an agent folder or a marker is a link. */
export function markSeen(common, sessionId, markers) {
	if (markers.length === 0) return null;
	const { root, problem } = safeSeenRoot(common);
	const session = sessionSeenDir(common, sessionId);
	let unsafe;
	try {
		unsafe = problem ?? linkProblem(session) ?? belowSessionLink(markers);
	} catch (error) {
		return `seen-marks not written: cannot check under ${root} (${codeOf(error)})`;
	}
	if (unsafe) return `seen-marks not written: ${unsafe}`;
	try {
		for (const marker of markers) {
			mkdirSync(dirname(marker), { recursive: true });
			writeFileSync(marker, "");
		}
	} catch (error) {
		return `seen-marks not written: cannot write under ${root} (${codeOf(error)})`;
	}
	return touchAndSweep(root, session);
}

/** Deletes a session's markers: null, or why they could not be deleted. Nothing is
    deleted when the seen-marks folder is not safe (safeSeenRoot). */
export function forgetSession(common, sessionId) {
	const { root, problem } = safeSeenRoot(common);
	if (problem) return problem;
	try {
		rmSync(sessionSeenDir(common, sessionId), { recursive: true, force: true });
		return null;
	} catch (error) {
		return `cannot delete under ${root} (${codeOf(error)})`;
	}
}
