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
// Once a run is let go, alone or beside others, a marker in the run's folder says which
// feature started: later runs of it are never stopped by the check (markStarted). Another
// feature in the same worktree is checked again.
// What it keeps is in the run's folder (run-log.ts), never in the worktree. The checks
// while a feature runs are run-overlap-watch.ts.
//
// Importable: gateStart, featureAt, isStarted, markStarted, isLeftForLater, Gate,
// START_ANYWAY, ONE_AFTER.

import { createHash } from "node:crypto";
import { join } from "node:path";
import { ANSWER_WINDOW_MS, isFreshHere } from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { overlapAnswerAt } from "../skills/_shared/overlap-answers.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import {
	checkPairs,
	clearNote,
	isFlagged,
	type Pair,
} from "./overlap-pairs.ts";
import type { AbsPath } from "./packet-types.ts";
import { readAnswerOf } from "./run-answer.ts";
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

/** What the start of the run in `own` does beside the features at work in `others`.
    `window` is the checkout whose hook keeps the developer's answers. */
export const gateStart = (
	repo: Home,
	at: {
		readonly own: AbsPath;
		readonly others: readonly AbsPath[];
		readonly window: Repo;
		readonly now: number;
	},
): Gate => {
	const { own, others } = at;
	if (others.length === 0) return { kind: "go", lines: [] };
	const { pairs } = checkPairs(repo, [own, ...others], { only: own });
	const refused = pairs.find((p) => p.result === "depends");
	if (refused !== undefined) return { kind: "depends", reason: refused.reason };
	const asked = pairs.filter(isFlagged);
	if (asked.length === 0) return { kind: "go", lines: goLines(pairs, own) };
	const id = idOf(own, asked);
	if (!isStartAnyway(at.window, id, at.now)) return askOf(asked, own, id);
	return { kind: "go", lines: goLines(pairs, own) };
};
