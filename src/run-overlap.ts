// run-overlap.ts: the pair check (overlap-pairs.ts) inside `odin run`.
//   at the start   while other features are at work in the repository (run-limit.ts), the
//                  worktree of the run is checked against each of them:
//                    depends              refused, nothing starts;
//                    shared-source, or a conflicting trial merge
//                                         the run stops with the question and the files,
//                                         unless the developer said `--start-anyway`; that
//                                         answer is kept, so the same files do not ask again;
//                    the others           one line each, and what a clear cannot see, once.
//   after a slice is accepted
//                  the trial merges with the other features at work are made again, and one
//                  that turned to conflicting is said once (mergeNews). What was seen last is
//                  kept beside the run's log, so this spans runs.
// Every file it keeps is in the run's folder (run-log.ts), never in the worktree.
//
// Importable: gateStart, keepStartAnyway, watchMerges, mergeNews, Gate.

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Merge } from "./overlap-kinds.ts";
import { trialMerge } from "./overlap-merge.ts";
import {
	activePaths,
	checkPairs,
	clearNote,
	type Pair,
} from "./overlap-pairs.ts";
import { Stopped } from "./run-step.ts";
import { type Repo, readGit } from "./status-git.ts";
import { pickNamed, readStatus } from "./status-read.ts";

type Home = Pick<Repo, "commonDir" | "root">;

/** What the start of a run does: stop with a question about `pairs`, or go on, saying
    `lines`. */
export type Gate =
	| { readonly kind: "ask"; readonly pairs: readonly Pair[] }
	| { readonly kind: "go"; readonly lines: readonly string[] };

const OK_FILE = "overlap-ok.json";
const SEEN_FILE = "overlap-seen.json";

const readJson = (file: string): unknown => {
	try {
		return JSON.parse(readFileSync(file, "utf-8"));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw new Stopped(`cannot read ${file}: ${String(error)}`);
	}
};

const writeJson = (folder: string, name: string, value: unknown): void => {
	mkdirSync(folder, { recursive: true });
	writeFileSync(join(folder, name), `${JSON.stringify(value)}\n`);
};

/** The files of `pair` that make it a question. */
const flagged = ({ shared, merge }: Pair): string[] =>
	[...new Set([...shared.source, ...merge.files])].sort();

const isFlagged = (pair: Pair): boolean =>
	pair.result === "shared-source" || pair.merge.status === "conflict";

const otherOf = (pair: Pair, own: string): string =>
	pair.worktrees[0] === own ? pair.worktrees[1] : pair.worktrees[0];

const otherName = (pair: Pair, own: string): string => {
	const at = pair.worktrees[0] === own ? 1 : 0;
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

/** Keeps that the developer starts `own` anyway beside each flagged pair. */
export const keepStartAnyway = (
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

/** The one line of a pair that may start. */
const goLine = (pair: Pair, own: string): string => {
	const name = otherName(pair, own);
	if (pair.result === "shared-guides")
		return `may run together with ${name}; both change ${pair.shared.guides.join(", ")}`;
	if (pair.result === "clear")
		return `may run together with ${name}: ${clearNote}`;
	return `beside ${name}: ${pair.reason}`;
};

/** What the start of the run in `own` does, beside the features at work in `others`;
    throws a Stopped when one of them and this one depend on each other. */
export const gateStart = (
	repo: Home,
	{
		own,
		others,
		folder,
		anyway,
	}: {
		readonly own: string;
		readonly others: readonly string[];
		readonly folder: string;
		readonly anyway: boolean;
	},
): Gate => {
	if (others.length === 0) return { kind: "go", lines: [] };
	const { pairs } = checkPairs(repo, [own, ...others], own);
	const refused = pairs.find((p) => p.result === "depends");
	if (refused !== undefined)
		throw new Stopped(`${refused.reason}; nothing was started`);
	const okayed = okayedIn(folder);
	const asked = pairs.filter((p) => isFlagged(p) && !isOkayed(okayed, p, own));
	if (asked.length > 0 && !anyway) return { kind: "ask", pairs: asked };
	if (asked.length > 0) keepStartAnyway(folder, own, asked);
	const lines = pairs.filter((p) => !isFlagged(p)).map((p) => goLine(p, own));
	const clear = lines.filter((line) => line.endsWith(clearNote));
	return {
		kind: "go",
		lines: [
			...lines.filter((line) => !line.endsWith(clearNote)),
			...clear.slice(0, 1),
		],
	};
};

/** The question of a gate that asks, for AskUserQuestion, and its text. */
export const askText = (
	pairs: readonly Pair[],
	own: string,
): { readonly question: string; readonly lines: readonly string[] } => {
	const parts = pairs.map((pair) => {
		const name = otherName(pair, own);
		return `${name} changes ${flagged(pair).join(", ")} too${pair.merge.status === "conflict" ? " (the trial merge conflicts)" : ""}`;
	});
	return {
		question: `${parts.join("; ")}. Run them one after the other (recommended), or start anyway?`,
		lines: parts,
	};
};

// ---- after an accepted slice -------------------------------------------------------

/** What was seen last: how many slices were accepted, and which trial merges conflicted. */
type Seen = {
	readonly accepted: number;
	readonly conflicting: readonly string[];
};

/** The lines to say, and what to keep, when `now` follows `seen`: a trial merge that
    turned to conflicting since the last accepted slice, once. */
export const mergeNews = (
	seen: Seen | null,
	now: {
		readonly accepted: number;
		readonly merges: { readonly [name: string]: Merge };
	},
): { readonly lines: readonly string[]; readonly state: Seen } => {
	const conflicting = Object.keys(now.merges)
		.filter((name) => now.merges[name]?.status === "conflict")
		.sort();
	const state = { accepted: now.accepted, conflicting };
	if (seen === null) return { lines: [], state };
	if (now.accepted <= seen.accepted) return { lines: [], state: seen };
	const lines = conflicting
		.filter((name) => !seen.conflicting.includes(name))
		.map(
			(name) =>
				`the trial merge with ${name} now conflicts in ${now.merges[name]?.files.join(", ")}`,
		);
	return { lines, state };
};

const isSeen = (value: unknown): value is Seen =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as Seen).accepted === "number" &&
	Array.isArray((value as Seen).conflicting);

/** How many slices of the feature of `root` were accepted. */
const acceptedIn = (root: string): number => {
	const feature = readStatus(root, pickNamed).picked.current;
	return (feature?.slices ?? []).filter(
		(s) => s.acceptance?.state === "accepted",
	).length;
};

const tipOf = (root: string): string | null => {
	const run = readGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
	return run.ok ? run.stdout.trim() : null;
};

/** The lines to say after a slice of the feature in `own` was accepted: the trial merges
    with the other features at work that turned to conflicting. */
export const watchMerges = (
	repo: Home,
	{ own, folder }: { readonly own: string; readonly folder: string },
): readonly string[] => {
	const kept = readJson(join(folder, SEEN_FILE));
	const seen = isSeen(kept) ? kept : null;
	const accepted = acceptedIn(own);
	if (seen !== null && accepted <= seen.accepted) return [];
	const others = activePaths(repo, []).filter((path) => path !== own);
	const tip = tipOf(own);
	const merges = Object.fromEntries(
		others.map((path) => [path, trialMerge(repo.root, tip, tipOf(path))]),
	);
	const news = mergeNews(seen, { accepted, merges });
	writeJson(folder, SEEN_FILE, news.state);
	return news.lines;
};
