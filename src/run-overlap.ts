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
// feature that needs the other is refused beside a waiting one: the needed one may start,
// but is still asked about shared source files and a conflicting trial merge.
// Two worktrees with slices of one feature hold each other only while a run moves; else an
// open map dependency between them is only said.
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
import { listed, QUESTION_MAX } from "./question-size.ts";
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

/** What the other side of `pair` changes too: with `max`, as many files as fit in so many
    characters, and how many more. */
const clashLine = (pair: Pair, own: AbsPath, max = Infinity): string => {
	const conflict =
		pair.merge.status === "conflict" ? " (the trial merge conflicts)" : "";
	const name = otherName(pair, own);
	const order =
		pair.result === "depends" ? `, and ${name} waits for this one` : "";
	const files = listed(flagged(pair), {
		max,
		more: (n) => `and ${n} more files`,
		by: ", ",
	});
	return `${name} changes ${files} too${conflict}${order}`;
};

/** What the lines of the question may take: the rest is for the feature's own name, the
    choice and where every file is (question-size.ts). */
const LINES_MAX = QUESTION_MAX - 500;

/** The lines of the question: `lines` when they fit, else shorter ones and where the whole
    ones are. The id is made of every file (idOf), shown or not. */
const askedLines = (
	pairs: readonly Pair[],
	own: AbsPath,
	lines: readonly string[],
): string => {
	const whole = lines.join("; ");
	if (whole.length <= LINES_MAX) return whole;
	const part = Math.floor(LINES_MAX / pairs.length);
	const cut = pairs.map((pair) => {
		const words = clashLine(pair, own, 0).length + 2;
		return clashLine(pair, own, Math.max(part - words, FILES_MIN));
	});
	const shown = listed(cut, {
		max: LINES_MAX,
		more: (n) => `and so do ${n} more features`,
	});
	return `${shown}. This is shortened: odin overlap lists every file`;
};

/** Room for the words that say how many files there are. */
const FILES_MIN = 30;

/** The question about `pairs`, and one line per pair. One after the other is recommended
    only when the other feature can be finished first: not when it needs this one. */
const askOf = (pairs: readonly Pair[], own: AbsPath, id: string): Gate => {
	const lines = pairs.map((pair) => clashLine(pair, own));
	const advice = pairs.some(({ result }) => result === "depends")
		? ""
		: " (recommended)";
	return {
		kind: "ask",
		id,
		question: `${askedLines(pairs, own, lines)}. Run them one after the other${advice}, or start anyway?`,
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

/** The feature whose run the marker in `folder` let go; undefined when the marker cannot
    be read. */
const startedIn = (folder: AbsPath): unknown => {
	try {
		return Object(readJson(join(folder, STARTED_FILE))).feature;
	} catch {
		return undefined;
	}
};

/** What a marked worktree is to a run of the feature `mine`:
      waits  it holds another unfinished feature whose run was let go: that one is under
             way but waits, for an answer, a decision or the usage limit;
      kin    the same, but of `mine` itself, such as another slice of it: waiting for that
             feature to finish would be waiting for itself;
      other  neither.
    A marker that cannot be read was written by a run of the feature that is there. */
const kindOf = (
	{ path, folder }: Marked,
	mine: string | null,
	read: Reader,
): "waits" | "kin" | "other" => {
	try {
		const status = read(path);
		const slug = status.picked.current?.slug ?? null;
		const started = startedIn(folder);
		const isThere = started === undefined || started === slug;
		if (!isActive(status) || !isThere) return "other";
		return slug === mine ? "kin" : "waits";
	} catch {
		return "waits";
	}
};

const NO_BRANCH =
	"is on no branch now (a rebase, or a detached HEAD), so it is not checked and holds nothing back";

/** What is said of a marked worktree that is on no branch now, as in a rebase: nothing
    says that it still works on the feature whose run was let go there. */
const looseLines = (
	{ path, folder }: Marked,
	read: Reader,
): readonly string[] => {
	const status = read(path);
	const { features } = status.picked;
	if (status.repo.facts.branch !== DETACHED) return [];
	const started = startedIn(folder);
	if (started === undefined)
		return [
			`beside ${path}: this worktree ${NO_BRANCH}; its feature is not known, since ${join(folder, STARTED_FILE)} cannot be read`,
		];
	if ("status" in features) return [];
	const found = features.find(({ slug }) => slug === started);
	if (found === undefined || isOver(status, found)) return [];
	return [`beside ${found.slug}: its worktree ${path} ${NO_BRANCH}`];
};

/** The marked worktrees beside the run in `own`, by what they are to it, and what is said
    of those on no branch. */
const sortedMarked = (
	marked: readonly Marked[],
	own: AbsPath,
	read: Reader,
) => {
	const kinds = marked.map((one) => ({
		one,
		kind: kindOf(one, read(own).picked.current?.slug ?? null, read),
	}));
	const of = (wanted: (typeof kinds)[number]["kind"]): readonly Marked[] =>
		kinds.filter(({ kind }) => kind === wanted).map(({ one }) => one);
	return {
		waiting: of("waits").map(({ path }) => path),
		kin: of("kin").map(({ path }) => path),
		loose: of("other").flatMap((one) => looseLines(one, read)),
	};
};

/** What is said of a pair of worktrees with one feature: only that the map has an open
    dependency between its items. */
const kinLines = (pair: Pair, own: AbsPath): readonly string[] =>
	pair.result === "depends"
		? [
				`beside ${otherOf(pair, own)}: ${pair.reason}; both worktrees are of one feature, so this holds nothing back`,
			]
		: [];

/** Whether both sides of `pair` change a source file, or their trial merge conflicts. */
const isClash = ({ shared, merge }: Pair): boolean =>
	shared.source.length > 0 || merge.status === "conflict";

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
	const { waiting, kin, loose } = sortedMarked(
		markedBeside(repo, at),
		own,
		read,
	);
	// In one order, so that the question keeps its id when a feature stops or goes on.
	const beside = [...at.others, ...waiting, ...kin].sort();
	if (beside.length === 0) return { kind: "go", lines: loose };
	const all = checkPairs(repo, [own, ...beside], { only: own, read }).pairs;
	const isKin = (pair: Pair) => kin.includes(otherOf(pair, own));
	const pairs = all.filter((pair) => !isKin(pair));
	const needs = pairs.filter((pair) => pair.result === "depends");
	// A feature that waits and needs this one does not refuse it, or neither could go on.
	const isWaiting = (pair: Pair) => waiting.includes(otherOf(pair, own));
	const refused = needs.find((pair) => pair.needs === own || !isWaiting(pair));
	if (refused !== undefined) return { kind: "depends", reason: refused.reason };
	// Those that are left need this one: only that refusal is waived, not the question.
	const asked = pairs.filter((pair) =>
		needs.includes(pair) ? isClash(pair) : isFlagged(pair),
	);
	const go: Gate = {
		kind: "go",
		lines: [
			...loose,
			...all.filter(isKin).flatMap((pair) => kinLines(pair, own)),
			...needs.map((pair) => goLine(pair, own)),
			...goLines(pairs, own),
		],
	};
	if (asked.length === 0) return go;
	const id = idOf(own, asked);
	return isStartAnyway(at.window, id, at.now) ? go : askOf(asked, own, id);
};
