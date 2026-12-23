// run-overlap.ts: the pair check (overlap-pairs.ts) before a feature's first step in
// `odin run`, while other features are at work in the repository (run-limit.ts). The
// worktree of the run is checked against each of them:
//   depends        the run stops before anything starts, and says which one needs which;
//   shared source files, or a conflicting trial merge
//                  the run stops with a question and the files. The question has an id of
//                  its own (`<8 hex>.o`) as its header, and only the developer's answer to
//                  it, as the window's cycle hook kept it (hooks/record-cycle-event.mjs),
//                  starts the run anyway: no flag does, so no session can say it for them;
//   the others     one line each, and what a clear cannot see, once.
// A feature that waits (for an answer, a decision or the usage limit) is still under way
// and is checked too, though it takes no place of run.max_features: its run was let go
// once (the marker below), its worktree is there and its branch names it, and it is not
// finished (overlap-side.ts). So one that is done holds nothing, and one that is given up
// holds nothing once its worktree is removed or on another branch. One whose worktree is
// on no branch, as in a rebase, holds nothing either, and a line says so. Only the
// feature that needs the other is held by a waiting one: the needed one may start beside it.
// Two worktrees with slices of one feature hold each other only while a run moves.
// Once a run is let go, alone or beside others, a marker in the run's folder says which
// feature started: later runs of it are never stopped by the check (markStarted). Another
// feature in the same worktree is checked again.
// What it keeps is in the run's folder (run-log.ts), never in the worktree. The checks
// while a feature runs are run-overlap-watch.ts.
//
// Importable: gateStart, featureAt, isStarted, markStarted, isLeftForLater, Gate,
// START_ANYWAY, ONE_AFTER.

import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ANSWER_WINDOW_MS, isFreshHere } from "../skills/_shared/approval.mjs";
import { cycleShardId, DETACHED } from "../skills/_shared/cycles.mjs";
import { overlapAnswerAt } from "../skills/_shared/overlap-answers.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import {
	checkPairs,
	clearNote,
	isFlagged,
	type Pair,
	type Reader,
	readerOf,
} from "./overlap-pairs.ts";
import { isActive, isOver } from "./overlap-side.ts";
import type { AbsPath } from "./packet-types.ts";
import { readAnswerOf } from "./run-answer.ts";
import { logAt, mainOf, pathsOf } from "./run-fleet.ts";
import { readJson, writeJson } from "./run-overlap-file.ts";
import { Stopped } from "./run-step.ts";
import type { Repo } from "./status-git.ts";
import { pickNamed, readStatus } from "./status-read.ts";

type Home = Pick<Repo, "commonDir" | "root">;

/** The option of the question that starts the run. */
export const START_ANYWAY = "Start anyway";
/** The one that leaves it for later. */
export const ONE_AFTER = "One after the other";

/** What the start of a run does. */
export type Gate =
	| { readonly kind: "depends"; readonly reason: string }
	| {
			readonly kind: "ask";
			readonly id: string;
			readonly question: string;
			readonly lines: readonly string[];
	  }
	| { readonly kind: "go"; readonly lines: readonly string[] };

const STARTED_FILE = "overlap-started.json";

/** The feature the branch of the worktree at `own` names, or null. */
export const featureAt = (own: AbsPath): string | null =>
	readStatus(own, pickNamed).picked.current?.slug ?? null;

/** Whether a run of `feature` in the worktree whose run folder is `folder` was let go
    once. */
export const isStarted = (folder: AbsPath, feature: string | null): boolean => {
	const kept = readJson(join(folder, STARTED_FILE));
	return (
		typeof kept === "object" &&
		kept !== null &&
		(kept as { feature?: unknown }).feature === feature
	);
};

/** Keeps that the run of `feature` in `folder` was let go, so the check never stops it
    again. */
export const markStarted = (folder: AbsPath, feature: string | null): void =>
	writeJson(folder, STARTED_FILE, { feature, at: new Date().toISOString() });

/** The files of `pair` that make it a question. */
const flagged = ({ shared, merge }: Pair): string[] =>
	[...new Set([...shared.source, ...merge.files])].sort();

const otherAt = (pair: Pair, own: AbsPath): 0 | 1 =>
	pair.worktrees[0] === own ? 1 : 0;

const otherOf = (pair: Pair, own: AbsPath): string =>
	pair.worktrees[otherAt(pair, own)];

const otherName = (pair: Pair, own: AbsPath): string => {
	const at = otherAt(pair, own);
	return pair.features[at] ?? pair.worktrees[at];
};

/** Whether the developer's newest answer to the question `id` was ONE_AFTER. It only
    tells the list that nothing waits (run-list.ts). */
export const isLeftForLater = (
	{ commonDir }: Pick<Home, "commonDir">,
	id: string,
): boolean => overlapAnswerAt(commonDir, id) === ONE_AFTER;

/** The id of the question about `pairs`: the same for the same worktrees, features and
    files. */
const idOf = (own: AbsPath, pairs: readonly Pair[]): string => {
	const key = JSON.stringify([
		cycleShardId(own),
		pairs.map((pair) => [otherOf(pair, own), pair.features, flagged(pair)]),
	]);
	return `${createHash("sha256").update(key).digest("hex").slice(0, 8)}.o`;
};

/** Whether the window's last answer, fresh, picks START_ANYWAY for the question `id`. */
const isStartAnyway = (window: Repo, id: string, now: number): boolean => {
	const { last, problem } = readAnswerOf(window);
	if (problem !== undefined)
		throw new Stopped(`${problem}; nothing was started`);
	if (last === undefined) return false;
	const clock = { now, windowMs: ANSWER_WINDOW_MS };
	if (!isFreshHere(last, realPosix(window.root), clock)) return false;
	const question = last.questions.find(({ header }) => header === id);
	return question?.answer === START_ANYWAY;
};

/** The one line of a pair that may start. */
const goLine = (pair: Pair, own: AbsPath): string => {
	const name = otherName(pair, own);
	if (pair.result === "shared-guides")
		return `may run together with ${name}; both change ${pair.shared.guides.join(", ")}`;
	if (pair.result === "clear")
		return `may run together with ${name}: ${clearNote}`;
	return `beside ${name}: ${pair.reason}`;
};

/** The lines of the pairs that may start, what a clear cannot see said once. */
const goLines = (pairs: readonly Pair[], own: AbsPath): string[] => {
	const lines = pairs.filter((p) => !isFlagged(p)).map((p) => goLine(p, own));
	const clear = lines.filter((line) => line.endsWith(clearNote));
	return [
		...lines.filter((line) => !line.endsWith(clearNote)),
		...clear.slice(0, 1),
	];
};

/** The question about `pairs`, and one line per pair. */
const askOf = (pairs: readonly Pair[], own: AbsPath, id: string): Gate => {
	const lines = pairs.map((pair) => {
		const conflict =
			pair.merge.status === "conflict" ? " (the trial merge conflicts)" : "";
		return `${otherName(pair, own)} changes ${flagged(pair).join(", ")} too${conflict}`;
	});
	return {
		kind: "ask",
		id,
		question: `${lines.join("; ")}. Run them one after the other (recommended), or start anyway?`,
		lines,
	};
};

/** A linked worktree where a run was let go once, and the run folder that says so. */
type Marked = { readonly path: string; readonly folder: string };

/** The marked worktrees other than `own` and those of `others`: no run works there. */
const markedBeside = (
	repo: Home,
	{ own, others }: Pick<Start, "own" | "others">,
): readonly Marked[] => {
	const main = mainOf(repo);
	const known = new Set([own, ...others].map(cycleShardId));
	return pathsOf(repo)
		.filter((path) => path !== main && !known.has(cycleShardId(path)))
		.map((path) => ({ path, folder: logAt(repo, path).root }))
		.filter(({ folder }) => existsSync(join(folder, STARTED_FILE)));
};

/** Whether a marked worktree holds the unfinished feature whose run was let go: it is
    under way but waits, for an answer, a decision or the usage limit. A marker that
    cannot be read was written by such a run. Not for a slice of the feature `mine`, that
    of the run itself: waiting for that feature to finish would be waiting for itself. */
const isUnderWay = (
	{ path, folder }: Marked,
	mine: string | null,
	read: Reader,
): boolean => {
	try {
		const status = read(path);
		const slug = status.picked.current?.slug ?? null;
		return slug !== mine && isActive(status) && isStarted(folder, slug);
	} catch {
		return true;
	}
};

/** The unfinished feature whose run was let go in a marked worktree that is on no branch
    now, as in a rebase: nothing says that it still works on it. Else null. */
const looseIn = ({ path, folder }: Marked, read: Reader): string | null => {
	const status = read(path);
	const { features } = status.picked;
	if (status.repo.facts.branch !== DETACHED || "status" in features)
		return null;
	const found = features.find(({ slug }) => isStarted(folder, slug));
	return found === undefined || isOver(status, found) ? null : found.slug;
};

/** What is said of a marked worktree that is not under way. */
const looseLines = (one: Marked, read: Reader): readonly string[] => {
	const name = looseIn(one, read);
	return name === null
		? []
		: [
				`beside ${name}: its worktree ${one.path} is on no branch now (a rebase, or a detached HEAD), so it is not checked and holds nothing back`,
			];
};

/** Whether `pair` is of a feature that waits and needs the one in `own`: that one may
    start, or neither could ever go on. */
const isWaitedFor = (
	pair: Pair,
	own: AbsPath,
	waiting: readonly string[],
): boolean =>
	pair.result === "depends" &&
	pair.needs !== own &&
	waiting.includes(otherOf(pair, own));

/** The pairs that may stop the start in `own`, and a line for each other one. */
const sortedPairs = (
	pairs: readonly Pair[],
	own: AbsPath,
	waiting: readonly string[],
): { readonly checked: readonly Pair[]; readonly free: readonly string[] } => {
	const isFree = (pair: Pair) => isWaitedFor(pair, own, waiting);
	return {
		checked: pairs.filter((pair) => !isFree(pair)),
		free: pairs.filter(isFree).map((pair) => goLine(pair, own)),
	};
};

type Start = {
	readonly own: AbsPath;
	readonly others: readonly AbsPath[];
	readonly window: Repo;
	readonly now: number;
};

/** What the start of the run in `own` does beside the features at work in `others`, and
    those under way that wait. `window` is the checkout whose hook keeps the developer's
    answers. */
export const gateStart = (repo: Home, at: Start): Gate => {
	const { own } = at;
	const read = readerOf();
	const marked = markedBeside(repo, at);
	const held = marked.filter((one) =>
		isUnderWay(one, read(own).picked.current?.slug ?? null, read),
	);
	const waiting = held.map(({ path }) => path);
	const loose = marked
		.filter((one) => !held.includes(one))
		.flatMap((one) => looseLines(one, read));
	// In one order, so that the question keeps its id when a feature stops or goes on.
	const beside = [...at.others, ...waiting].sort();
	if (beside.length === 0) return { kind: "go", lines: loose };
	const { pairs } = checkPairs(repo, [own, ...beside], { only: own, read });
	const { checked, free } = sortedPairs(pairs, own, waiting);
	const refused = checked.find((p) => p.result === "depends");
	if (refused !== undefined) return { kind: "depends", reason: refused.reason };
	const asked = checked.filter(isFlagged);
	const lines = [...loose, ...free, ...goLines(checked, own)];
	const go: Gate = { kind: "go", lines };
	if (asked.length === 0) return go;
	const id = idOf(own, asked);
	return isStartAnyway(at.window, id, at.now) ? go : askOf(asked, own, id);
};
