// night-commits.ts: what the night did to a feature beside the choices that its sessions
// recorded (night-choices.ts). A session records its choices itself, so one that it left
// out is in no list. The run log (run-log.ts) says when each turn of a night began and
// ended, and git says which commits were made in it. A commit is explained when
//   its turn built a slice (`implement`, for one slice): that slice is what the developer
//   is asked about; or
//   a choice was recorded in the same turn.
// The rest is named. A log line that cannot be read tells nothing here: `odin run` itself
// stops at it.
//
// The same log holds the commits that git told each session it made (run-commits.ts). Any
// other one may be the developer's (commitsByHand), also one made while a session worked:
// the time of a commit says nothing of who made it.
//
// Importable: nightWork, commitsByHand, commitsText, linesIn, NightWork.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { AbsPath } from "./packet-types.ts";
import { listed } from "./question-size.ts";
import { readGit } from "./status-git.ts";

type Turn = {
	readonly since: number;
	/** When it ended (ms); a turn whose end no line tells is not over. */
	readonly until: number;
	readonly label: string;
	readonly stage: string;
	readonly isAtNight: boolean;
	/** The short ids of the commits that its session made, as far as it was told. */
	readonly made: readonly string[];
};

export type NightWork = {
	/** Whether a session of a night worked on the feature. */
	readonly hasTurns: boolean;
	/** The commits that nothing explains, `abc1234 subject`, oldest first. */
	readonly unexplained: readonly string[];
};

type Line = { readonly [field: string]: unknown };

const lineOf = (text: string): Line => {
	try {
		return Object(JSON.parse(text)) as Line;
	} catch {
		return {};
	}
};

/** The lines of a run log with the text `text`; an empty one for what cannot be read. */
export const linesIn = (text: string): readonly Line[] =>
	text.split("\n").map(lineOf);

/** The turns in the log `file`. */
const turnsIn = (file: AbsPath): readonly Turn[] => {
	const lines = linesIn(readFileSync(file, "utf-8"));
	return lines.flatMap((line, i) => {
		if (line.event !== "starting") return [];
		const end = lines
			.slice(i + 1)
			.find(({ event }) => ["ended", "asked", "starting"].includes(`${event}`));
		const until = Date.parse(String(end?.at));
		return {
			since: Number(line.since),
			until: Number.isNaN(until) ? Number.POSITIVE_INFINITY : until,
			label: String(line.label),
			stage: String(line.stage),
			isAtNight: line.night === true,
			made: Array.isArray(end?.commits) ? end.commits.map(String) : [],
		};
	});
};

const allTurns = (commonDir: AbsPath): readonly Turn[] => {
	const folder = join(commonDir, "odin", "run");
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.map((name) => join(folder, name, "steps.jsonl"))
		.filter((file) => existsSync(file))
		.flatMap(turnsIn);
};

/** The turns that worked on `feature`, by day and at night. */
const turnsOf = (commonDir: AbsPath, feature: string): readonly Turn[] =>
	allTurns(commonDir).filter(
		({ label }) => label === feature || label.startsWith(`${feature} `),
	);

type Commit = {
	readonly at: number;
	readonly sha: string;
	readonly text: string;
};

const LIST_MAX = 400;

/** The commits `made` in one sentence of a question, and how many it leaves out. */
export const commitsText = (made: readonly string[]): string =>
	listed(made, {
		max: LIST_MAX,
		more: (n) => `and ${n} more, which git log shows`,
	});

/** The commits that `git log ...revs` lists, oldest first; null when git cannot say. */
const commitsIn = (
	root: AbsPath,
	revs: readonly string[],
): readonly Commit[] | null => {
	const format = "--format=%ct %H %h %s";
	const run = readGit(root, ["log", "--reverse", format, ...revs, "--"]);
	if (!run.ok) return null;
	return run.stdout
		.split("\n")
		.filter((line) => line !== "")
		.map((line) => {
			const [time = "", sha = "", ...rest] = line.split(" ");
			return { at: Number(time) * 1000, sha, text: rest.join(" ") };
		});
};

/** The commits on the way to `tip` that were made since `since`, oldest first. */
const commitsSince = (
	root: AbsPath,
	tip: string,
	since: number,
): readonly Commit[] => {
	const after = `--since=${new Date(since - 1000).toISOString()}`;
	return commitsIn(root, ["--no-merges", after, tip]) ?? [];
};

/** The commits of `revs` that no session of `odin run` on `feature` is known to have made,
    `abc1234 subject`, oldest first: they may be the developer's own. Null when git cannot
    say. */
export const commitsByHand = (
	{ commonDir, root }: { readonly commonDir: AbsPath; readonly root: AbsPath },
	{
		feature,
		revs,
	}: { readonly feature: string; readonly revs: readonly string[] },
): readonly string[] | null => {
	const known = turnsOf(commonDir, feature).flatMap(({ made }) => made);
	return (
		commitsIn(root, revs)
			?.filter(({ sha }) => !known.some((id) => sha.startsWith(id)))
			.map(({ text }) => text) ?? null
	);
};

/** What the nights since `seen` (ms) did to `feature`, up to the commit `tip`; `chosen` is
    when each choice was recorded. */
export const nightWork = (
	{ commonDir, root }: { readonly commonDir: AbsPath; readonly root: AbsPath },
	{
		feature,
		tip,
		seen,
		chosen,
	}: {
		readonly feature: string;
		readonly tip: string | null;
		readonly seen: number;
		readonly chosen: readonly number[];
	},
): NightWork => {
	const turns = turnsOf(commonDir, feature).filter(
		(turn) => turn.isAtNight && turn.since > seen,
	);
	if (turns.length === 0) return { hasTurns: false, unexplained: [] };
	const isExplained = (turn: Turn): boolean =>
		isBuild(turn, feature) ||
		chosen.some((at) => at >= turn.since && at <= turn.until);
	const first = Math.min(...turns.map(({ since }) => since));
	const made = tip === null ? [] : commitsSince(root, tip, first);
	const unexplained = made.filter(({ at }) => {
		const its = turns.filter((turn) => isMadeIn(turn, at));
		return its.length > 0 && !its.some(isExplained);
	});
	return { hasTurns: true, unexplained: unexplained.map(({ text }) => text) };
};

/** Whether the turn worked on one slice of `feature`. */
const isBuild = ({ stage, label }: Turn, feature: string): boolean =>
	stage === "implement" && label !== feature;

/** Whether a commit of the time `at`, which has no parts of a second, is of the turn. */
const isMadeIn = ({ since, until }: Turn, at: number): boolean =>
	at + 999 >= since && at <= until;
