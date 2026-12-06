// status-activity.ts — what `odin status` reads beside the artifacts, each through its
// owning module and read-only:
//   activity       the latest stage on this branch, from the cycle log (cycles.mjs
//                  readAllCycleLogs reads the legacy log and every worktree's shard
//                  together, cycle-timing.mjs stageSpans orders the stages);
//   handoff        a pending chain handoff, `<git-dir>/odin/handoff.json` (handoff.mjs
//                  parseHandoff and handoffDrift, the same reading the clear hook does);
//   session state  the compaction snapshot hooks/session-state-preserve.mjs writes to
//                  `.odin/.claude/session-state.json` (its `compactedAt` and commit);
//   issue drafts   the pending odin issue drafts (odin-issue.mjs pendingDrafts).
// Each is ok, `none` (looked, nothing there) or unavailable/broken with why; a part that
// cannot be read is also returned as `broken`, never shown as none. A link to a missing
// target on the way to the handoff or the session state (the file, or a folder above
// it) is there, so it is broken, not none: existsSync alone would read it as absent (the
// odin-config.mjs dangling-link rule).

import { existsSync, lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { stageSpans } from "../skills/_shared/cycle-timing.mjs";
import {
	type CycleLogs,
	cycleLogPath,
	readAllCycleLogs,
} from "../skills/_shared/cycles.mjs";
import {
	HANDOFF_FILE,
	type HandoffRecord,
	HandoffUnreadable,
	handoffDrift,
	parseHandoff,
} from "../skills/_shared/handoff.mjs";
import { issuesDir, pendingDrafts } from "../skills/_shared/odin-issue.mjs";
import { SESSION_STATE_FILE } from "../skills/_shared/session-state-path.mjs";
import { shownPath } from "./packet-input.ts";
import {
	branchOf,
	isDated,
	malformedLineDiagnostics,
	type Unavailable,
	unavailable,
} from "./stats-log.ts";
import type { Broken } from "./status-artifacts.ts";
import type { Repo } from "./status-git.ts";

type None = { readonly status: "none" };
type NoneWhy = { readonly status: "none"; readonly reason: string };
type BrokenPart = { readonly status: "broken"; readonly reason: string };

const NONE: None = { status: "none" };

export type Activity =
	| {
			readonly status: "ok";
			readonly branch: string;
			readonly stage: string;
			readonly time: string;
	  }
	| NoneWhy
	| Unavailable;

export type Handoff =
	| {
			readonly status: "pending";
			readonly next: string;
			readonly time: string | null;
			readonly artifact: string | null;
			readonly drift: "changed" | "missing" | null;
			readonly slice: string | null;
			readonly branch: string | null;
	  }
	| None
	| BrokenPart;

export type SessionState =
	| {
			readonly status: "saved";
			readonly time: string;
			readonly commit: string | null;
	  }
	| None
	| BrokenPart;

export type IssueDrafts =
	| { readonly status: "ok"; readonly pending: number }
	| None
	| Unavailable;

export type Side = {
	readonly activity: Activity;
	readonly handoff: Handoff;
	readonly session_state: SessionState;
	readonly issue_drafts: IssueDrafts;
	readonly broken: readonly Broken[];
	readonly diagnostics: readonly string[];
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

type Part<T> = {
	readonly value: T;
	readonly broken?: Broken;
	readonly diagnostics?: readonly string[];
};

const lastStage = (read: CycleLogs, branch: string): Part<Activity> => {
	const { records } = read;
	const diagnostics = malformedLineDiagnostics(read.malformedByFile);
	const own = records.filter(isDated).filter((rec) => branchOf(rec) === branch);
	if (own.length === 0)
		return {
			value: { status: "none", reason: `no cycle record for ${branch}` },
			diagnostics,
		};
	const last = stageSpans(own).at(-1);
	const value: Activity = last
		? { status: "ok", branch, stage: String(last.stage), time: last.time }
		: { status: "none", reason: `no stage record for ${branch}` };
	return { value, diagnostics };
};

/** The log file or folder a cycles.mjs read error names (its `path`), else null. */
const brokenPathOf = (error: unknown): string | null => {
	const path = (error as { path?: unknown } | null)?.path;
	return typeof path === "string" ? path : null;
};

const readActivity = (repo: Repo): Part<Activity> => {
	try {
		const read = readAllCycleLogs(repo.commonDir);
		if (!read.exists) return { value: unavailable("no cycle log") };
		return lastStage(read, repo.facts.branch);
	} catch (error) {
		const reason = `cannot read the cycle log: ${messageOf(error)}`;
		const log = brokenPathOf(error) ?? cycleLogPath(repo.commonDir);
		return {
			value: unavailable(reason),
			broken: { target: shownPath(repo.root, log), reason },
		};
	}
};

/** The worktree, and the folder its `.odin/` is read under. */
type Roots = { readonly repo: Repo; readonly home: string };

/** A file `rel` (with `/` separators) under the folder `base`. */
type Spot = { readonly base: string; readonly rel: string };

/** Where a spot stands: there to read (at `path`), absent (nothing at the file or on
    the way to it), or dangling (a link to a missing target is: the file itself or a
    folder above it, with why). */
type Presence =
	| { readonly state: "there"; readonly path: string }
	| { readonly state: "absent" }
	| { readonly state: "dangling"; readonly reason: string };

/** A presence worth reading: there, or dangling (and so broken). */
type Found = Exclude<Presence, { readonly state: "absent" }>;

const isDangling = (path: string): boolean =>
	lstatSync(path, { throwIfNoEntry: false }) !== undefined &&
	statSync(path, { throwIfNoEntry: false }) === undefined;

const presenceOf = ({ base, rel }: Spot): Presence => {
	const parts = rel.split("/");
	const path = join(base, ...parts);
	if (existsSync(path)) return { state: "there", path };
	if (isDangling(path))
		return { state: "dangling", reason: "is a link to a missing file" };
	const folder = parts
		.slice(0, -1)
		.map((_, i) => parts.slice(0, i + 1).join("/"))
		.find((prefix) => isDangling(join(base, ...prefix.split("/"))));
	return folder === undefined
		? { state: "absent" }
		: { state: "dangling", reason: `${folder} is a link to a missing folder` };
};

/** The handoff artifact's drift, looked for in the worktree, then at `home` (a
    gitignored `.odin/` lives only in the main checkout). */
const driftOf = (rec: HandoffRecord, roots: Roots) => {
	const here = handoffDrift(rec, roots.repo.root);
	return here === "missing" && roots.home !== roots.repo.root
		? handoffDrift(rec, roots.home)
		: here;
};

const pendingOf = (rec: HandoffRecord, roots: Roots): Handoff => ({
	status: "pending",
	next: rec.next,
	time: rec.time ?? null,
	artifact: rec.artifact?.path ?? null,
	drift: driftOf(rec, roots),
	slice: rec.slice ?? null,
	branch: rec.branch ?? null,
});

const handoffAt = (found: Found, roots: Roots): Handoff => {
	if (found.state === "dangling")
		return { status: "broken", reason: found.reason };
	try {
		return pendingOf(parseHandoff(readFileSync(found.path, "utf-8")), roots);
	} catch (error) {
		const reason =
			error instanceof HandoffUnreadable
				? error.message
				: `cannot read: ${messageOf(error)}`;
		return { status: "broken", reason };
	}
};

const readHandoff = (roots: Roots): Part<Handoff> => {
	const { repo } = roots;
	const found = presenceOf({ base: repo.gitDir, rel: HANDOFF_FILE });
	if (found.state === "absent") return { value: NONE };
	const value = handoffAt(found, roots);
	if (value.status !== "broken") return { value };
	return {
		value,
		broken: {
			target: shownPath(repo.root, join(repo.gitDir, HANDOFF_FILE)),
			reason: `handoff ${value.reason}`,
		},
	};
};

const field = (value: unknown, key: string): unknown =>
	typeof value === "object" && value !== null && key in value
		? (value as Record<string, unknown>)[key]
		: undefined;

const sessionOf = (text: string): SessionState => {
	let state: unknown;
	try {
		state = JSON.parse(text);
	} catch {
		return { status: "broken", reason: "invalid JSON" };
	}
	const time = field(state, "compactedAt");
	if (typeof time !== "string" || Number.isNaN(Date.parse(time)))
		return { status: "broken", reason: "no readable compactedAt" };
	const commit = field(field(state, "git"), "commit");
	return {
		status: "saved",
		time,
		commit: typeof commit === "string" ? commit : null,
	};
};

const sessionAt = (found: Found): SessionState => {
	if (found.state === "dangling")
		return { status: "broken", reason: found.reason };
	try {
		return sessionOf(readFileSync(found.path, "utf-8"));
	} catch (error) {
		return { status: "broken", reason: `cannot read: ${messageOf(error)}` };
	}
};

const readSessionState = (repo: Repo): Part<SessionState> => {
	const found = presenceOf({ base: repo.root, rel: SESSION_STATE_FILE });
	if (found.state === "absent") return { value: NONE };
	const value = sessionAt(found);
	if (value.status !== "broken") return { value };
	return {
		value,
		broken: {
			target: SESSION_STATE_FILE,
			reason: `session state ${value.reason}`,
		},
	};
};

const readDrafts = (repo: Repo): Part<IssueDrafts> => {
	const queue = issuesDir(repo.commonDir);
	try {
		const pending = pendingDrafts(queue).length;
		return { value: pending > 0 ? { status: "ok", pending } : NONE };
	} catch (error) {
		const reason = messageOf(error);
		return {
			value: unavailable(reason),
			broken: { target: shownPath(repo.root, queue), reason },
		};
	}
};

/** The activity, handoff, session state and issue drafts of `repo`, read-only; a
    handoff's artifact is also looked for under `home` (status-home.ts). */
export const readSide = (repo: Repo, home: string = repo.root): Side => {
	const parts = {
		activity: readActivity(repo),
		handoff: readHandoff({ repo, home }),
		session_state: readSessionState(repo),
		issue_drafts: readDrafts(repo),
	};
	const all = Object.values(parts);
	return {
		activity: parts.activity.value,
		handoff: parts.handoff.value,
		session_state: parts.session_state.value,
		issue_drafts: parts.issue_drafts.value,
		broken: all.flatMap((part) => (part.broken ? [part.broken] : [])),
		diagnostics: all.flatMap((part) => part.diagnostics ?? []),
	};
};
