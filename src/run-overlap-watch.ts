// run-overlap-watch.ts: the pair check while a feature runs in `odin run`. It reports and
// never stops the run:
//   a new contract approval   the pairs with the other features at work are checked
//                             again, and each that is not clear is said (recheckNews);
//   a new accepted slice      the trial merges with them are made again, and one that
//                             turned to conflicting is said once (mergeNews).
// What was seen last is kept beside the run's log (`overlap-seen.json`), so this spans
// runs; the first look only keeps what it saw.
//
// Importable: watchRun, mergeNews, recheckNews.

import { join } from "node:path";
import type { Merge } from "./overlap-kinds.ts";
import { trialMerge } from "./overlap-merge.ts";
import {
	activePaths,
	checkPairs,
	type Pair,
	pairHead,
	readerOf,
} from "./overlap-pairs.ts";
import { readJson, writeJson } from "./run-overlap-file.ts";
import { isApproved } from "./status-artifacts.ts";
import { type Repo, readGit } from "./status-git.ts";
import type { StatusRead } from "./status-read.ts";

type Home = Pick<Repo, "commonDir" | "root">;

/** What was seen last: how many slices were approved and accepted, and which trial
    merges conflicted. */
type Seen = {
	readonly approved: number;
	readonly accepted: number;
	readonly conflicting: readonly string[];
};

const SEEN_FILE = "overlap-seen.json";

/** The lines to say, and what to keep, when `now` follows `seen`: a trial merge that
    turned to conflicting since the last accepted slice, once. */
export const mergeNews = (
	seen: Pick<Seen, "accepted" | "conflicting"> | null,
	now: {
		readonly accepted: number;
		readonly merges: { readonly [name: string]: Merge };
	},
): {
	readonly lines: readonly string[];
	readonly state: Pick<Seen, "accepted" | "conflicting">;
} => {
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

/** The lines to say when `approved` slices follow `seen` approved ones: each pair that is
    not clear, after a new approval only. */
export const recheckNews = (
	seen: number | null,
	approved: number,
	pairs: readonly Pair[],
): readonly string[] =>
	seen === null || approved <= seen
		? []
		: pairs
				.filter((pair) => pair.result !== "clear")
				.map((pair) => `after the new approval: ${pairHead(pair)}`);

const isSeen = (value: unknown): value is Seen =>
	typeof value === "object" &&
	value !== null &&
	typeof (value as Seen).accepted === "number" &&
	typeof (value as Seen).approved === "number" &&
	Array.isArray((value as Seen).conflicting);

/** How many slices of the feature read as `read` were approved, and accepted. */
const countsOf = (read: StatusRead) => {
	const slices = read.picked.current?.slices ?? [];
	return {
		approved: slices.filter((s) => isApproved(s.approval)).length,
		accepted: slices.filter((s) => s.acceptance?.state === "accepted").length,
	};
};

/** Whether `counts` hold a new approval or acceptance since `seen`, or nothing was seen. */
const isNews = (
	seen: Seen | null,
	counts: Pick<Seen, "approved" | "accepted">,
): boolean =>
	seen === null ||
	counts.approved > seen.approved ||
	counts.accepted > seen.accepted;

const tipOf = (root: string): string | null => {
	const run = readGit(root, ["rev-parse", "--verify", "--quiet", "HEAD"]);
	return run.ok ? run.stdout.trim() : null;
};

/** The lines to say about the feature in `own` and the other features at work, after a
    new approval or a new accepted slice there. */
export const watchRun = (
	repo: Home,
	{ own, folder }: { readonly own: string; readonly folder: string },
): readonly string[] => {
	const kept = readJson(join(folder, SEEN_FILE));
	const seen = isSeen(kept) ? kept : null;
	const read = readerOf();
	const counts = countsOf(read(own));
	if (!isNews(seen, counts)) return [];
	const others = activePaths(repo, [], read).filter((path) => path !== own);
	const tip = tipOf(own);
	const merges = Object.fromEntries(
		others.map((path) => [path, trialMerge(repo.root, tip, tipOf(path))]),
	);
	const merged = mergeNews(seen, { accepted: counts.accepted, merges });
	const rechecked =
		seen !== null && counts.approved > seen.approved
			? checkPairs(repo, [own, ...others], { only: own, read }).pairs
			: [];
	writeJson(folder, SEEN_FILE, { ...merged.state, approved: counts.approved });
	return [
		...recheckNews(seen?.approved ?? null, counts.approved, rechecked),
		...merged.lines,
	];
};
