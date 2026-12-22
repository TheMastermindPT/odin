// run-overlap.ts: the pair check (overlap-pairs.ts) before a feature's first step in
// `odin run`, while other features are at work in the repository (run-limit.ts). The
// worktree of the run is checked against each of them:
//   depends        the run stops before anything starts, and says which one needs which;
//   shared source files, or a conflicting trial merge
//                  the run stops with a question and the files. The question has an id of
//                  its own (`<8 hex>.o`) as its header, and only the developer's answer to
//                  it, as the window's cycle hook kept it (hooks/record-cycle-event.mjs),
//                  starts the run anyway: no flag does, so no session can say it for them.
//                  That answer is kept for those files, so the same files do not ask again;
//   the others     one line each, and what a clear cannot see, once.
// What it keeps is in the run's folder (run-log.ts), never in the worktree. The checks
// while a feature runs are run-overlap-watch.ts.
//
// Importable: gateStart, Gate, START_ANYWAY.

import { createHash } from "node:crypto";
import { join } from "node:path";
import { ANSWER_WINDOW_MS, isFreshHere } from "../skills/_shared/approval.mjs";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import {
	checkPairs,
	clearNote,
	isFlagged,
	type Pair,
} from "./overlap-pairs.ts";
import { readAnswerOf } from "./run-answer.ts";
import { readJson, writeJson } from "./run-overlap-file.ts";
import { Stopped } from "./run-step.ts";
import type { Repo } from "./status-git.ts";

type Home = Pick<Repo, "commonDir" | "root">;

/** The option of the question that starts the run. */
export const START_ANYWAY = "Start anyway";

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

const OK_FILE = "overlap-ok.json";

/** The files of `pair` that make it a question. */
const flagged = ({ shared, merge }: Pair): string[] =>
	[...new Set([...shared.source, ...merge.files])].sort();

const otherAt = (pair: Pair, own: string): 0 | 1 =>
	pair.worktrees[0] === own ? 1 : 0;

const otherOf = (pair: Pair, own: string): string =>
	pair.worktrees[otherAt(pair, own)];

const otherName = (pair: Pair, own: string): string => {
	const at = otherAt(pair, own);
	return pair.features[at] ?? pair.worktrees[at];
};

type Okayed = { readonly [path: string]: readonly string[] };

const okayedIn = (folder: string): Okayed => {
	const kept = readJson(join(folder, OK_FILE));
	return typeof kept === "object" && kept !== null ? (kept as Okayed) : {};
};

/** Whether the developer said to start anyway with every flagged file of `pair`. */
const isOkayed = (okayed: Okayed, pair: Pair, own: string): boolean => {
	const kept = new Set(okayed[otherOf(pair, own)] ?? []);
	return flagged(pair).every((file) => kept.has(file));
};

/** Keeps that the developer starts `own` anyway beside each of `pairs`. */
const keepOkayed = (
	folder: string,
	own: string,
	pairs: readonly Pair[],
): void => {
	const okayed: { [path: string]: readonly string[] } = {
		...okayedIn(folder),
	};
	for (const pair of pairs) okayed[otherOf(pair, own)] = flagged(pair);
	writeJson(folder, OK_FILE, okayed);
};

/** The id of the question about `pairs`: the same for the same worktree and files. */
const idOf = (own: string, pairs: readonly Pair[]): string => {
	const key = JSON.stringify([
		cycleShardId(own),
		pairs.map((pair) => [otherOf(pair, own), flagged(pair)]),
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
const goLine = (pair: Pair, own: string): string => {
	const name = otherName(pair, own);
	if (pair.result === "shared-guides")
		return `may run together with ${name}; both change ${pair.shared.guides.join(", ")}`;
	if (pair.result === "clear")
		return `may run together with ${name}: ${clearNote}`;
	return `beside ${name}: ${pair.reason}`;
};

/** The lines of the pairs that may start, what a clear cannot see said once. */
const goLines = (pairs: readonly Pair[], own: string): string[] => {
	const lines = pairs.filter((p) => !isFlagged(p)).map((p) => goLine(p, own));
	const clear = lines.filter((line) => line.endsWith(clearNote));
	return [
		...lines.filter((line) => !line.endsWith(clearNote)),
		...clear.slice(0, 1),
	];
};

/** The question about `pairs`, and one line per pair. */
const askOf = (pairs: readonly Pair[], own: string, id: string): Gate => {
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
		readonly own: string;
		readonly others: readonly string[];
		readonly folder: string;
		readonly window: Repo;
		readonly now: number;
	},
): Gate => {
	const { own, others, folder } = at;
	if (others.length === 0) return { kind: "go", lines: [] };
	const { pairs } = checkPairs(repo, [own, ...others], { only: own });
	const refused = pairs.find((p) => p.result === "depends");
	if (refused !== undefined) return { kind: "depends", reason: refused.reason };
	const okayed = okayedIn(folder);
	const asked = pairs.filter((p) => isFlagged(p) && !isOkayed(okayed, p, own));
	if (asked.length === 0) return { kind: "go", lines: goLines(pairs, own) };
	const id = idOf(own, asked);
	if (!isStartAnyway(at.window, id, at.now)) return askOf(asked, own, id);
	keepOkayed(folder, own, asked);
	return { kind: "go", lines: goLines(pairs, own) };
};
