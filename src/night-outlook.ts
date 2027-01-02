// night-outlook.ts: what `odin night on` says before the developer goes to sleep: for each
// worktree with a feature whether the night will move it, with how much, and the command
// that starts it; or that it will not, and why. Only `odin run` works on alone: an ordinary
// window stops at its first question.
//
// What a run would do there is asked of `odin run --dry-run` itself, at the time the night
// begins, so that the two never disagree. That starts nothing and writes nothing.
// How far it will come cannot be known, only how much there is: the approved slices that
// are not done, then the trials that may come after them (run-trial.ts).
//
// When that work is likely to run out is night-ends.ts; what the developer can answer before
// they sleep is night-asks.ts.
//
// Importable: outlookOf, Tonight, TONIGHT_PROPERTIES.

import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { laterSlices } from "../skills/_shared/later-slices.mjs";
import { clockOf } from "../skills/_shared/night-times.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { schema } from "./contract.ts";
import { ASK_SCHEMA, type Ask, askLines, asksOf } from "./night-asks.ts";
import {
	endOf,
	type History,
	historyOf,
	stopLines,
	withOpen,
} from "./night-ends.ts";
import { type RunAt, runFeature } from "./run.ts";
import { INTERRUPTED, UNCOMMITTED } from "./run-decision.ts";
import { isFollowed, logAt, mainOf, pathsOf } from "./run-fleet.ts";
import { maxFeatures, runningPaths } from "./run-limit.ts";
import type { RunLog } from "./run-log.ts";
import { gateStart, isStarted } from "./run-overlap.ts";
import { listOf } from "./run-question.ts";
import { standingWord } from "./run-said.ts";
import { goOnCommand } from "./run-target.ts";
import { maxTrials, whyShared } from "./run-trial.ts";
import {
	type FeatureView,
	isApproved,
	stoodCommit,
} from "./status-artifacts.ts";
import { type Repo, readRepo } from "./status-git.ts";
import { pickNamed, readStatus } from "./status-read.ts";

type Outlook = {
	readonly feature: string;
	readonly worktree: string;
	/** What the night does there, or null when it does nothing. */
	readonly goes_on: string | null;
	/** Why it does nothing; null when it goes on. */
	readonly why: string | null;
	/** The command that starts it from where the call was, with the folder to give it from on
	    a line before it when that is another one; null when that would not help, when no
	    place is left for it (`run.max_features`), or when a run works there already. */
	readonly start: string | null;
	/** When its work is likely to run out (ISO), an estimate; null when it does not go on,
	    or when that cannot be told. */
	readonly runs_out: string | null;
};

const TEXT_OR_NULL = schema.oneOf(schema.string(), schema.null());

/** What `odin night on` gives of tonight. */
export const TONIGHT_PROPERTIES = {
	outlook: schema.array(
		schema.object({
			feature: schema.string(),
			worktree: schema.string(),
			goes_on: TEXT_OR_NULL,
			why: TEXT_OR_NULL,
			start: TEXT_OR_NULL,
			runs_out: TEXT_OR_NULL,
		}),
	),
	before_sleep: schema.array(ASK_SCHEMA),
};

type At = {
	/** The repository as the call sees it. */
	readonly here: Repo;
	readonly env: NodeJS.ProcessEnv;
	/** When the night begins (ms). */
	readonly start: number;
	readonly history: History;
};

type Found = {
	readonly path: string;
	readonly feature: FeatureView;
	/** The home of `.odin/`. */
	readonly home: string;
};

/** The worktrees whose branch a feature names. One whose slices are all accepted may still
    have others planned, or its reviews to come: the run itself says. */
const featuresIn = (here: Repo): readonly Found[] =>
	pathsOf(here).flatMap((path) => {
		const { picked, home } = readStatus(path, pickNamed);
		const { current: feature } = picked;
		return feature === null ? [] : [{ path: realPosix(path), feature, home }];
	});

const plural = (count: number, one: string): string =>
	`${count === 0 ? "no" : count} ${one}${count === 1 || count === 0 ? "" : "s"}`;

/** The slices that the plan of `feature` names and that have no file yet. */
const plannedIn = ({ feature, home }: Found): readonly string[] => {
	if (feature.intent === null) return [];
	const text = readFileSync(join(home, feature.intent.file), "utf-8");
	const known = feature.slices.flatMap(({ id, file }) => [
		id.toLowerCase(),
		basename(file, ".md").toLowerCase(),
	]);
	return laterSlices(parseFrontmatter(text).later_slices).filter(
		(id) => !known.includes(id.toLowerCase()),
	);
};

/** Why the feature can have no trial, since git does not ignore its files; or null. */
const whySharedIn = ({ feature, home }: Found): string | null => {
	const files = [feature.intent, ...feature.slices].flatMap((one) =>
		one === null ? [] : [join(home, one.file)],
	);
	return files.map(whyShared).find((why) => why !== null) ?? null;
};

/** Which of the slices `waiting` for an approval the night may build as trials. */
const trialsOf = (found: Found, waiting: readonly string[], repo: Repo) => {
	const shared = whySharedIn(found);
	const trials = shared === null ? waiting.slice(0, maxTrials(repo)) : [];
	const most = trials.length > 1 ? "up to " : "";
	const why = shared === null ? "" : ` (${shared})`;
	return { trials, text: `${most}${plural(trials.length, "trial")}${why}` };
};

/** What there is to do from the step `next` on, and when that is likely done for a start at
    `from` (ms). How many trials it will be depends on what their readers say (run-shift.ts):
    the time counts them all. */
const amountFrom = (
	found: Found,
	next: string,
	{
		here: repo,
		history,
		from,
	}: Pick<At, "here" | "history"> & { readonly from: number },
) => {
	const { slug, slices } = found.feature;
	const at = slices.findIndex(({ file }) => next.includes(basename(file)));
	const [, later = "the whole feature"] = /\.md["']? (\S+)$/.exec(next) ?? [];
	const left = at === -1 ? [] : slices.slice(at);
	const open = left.filter((slice) => stoodCommit(slice) === null);
	const approved = open.filter(({ approval }) => isApproved(approval));
	const waiting = [
		...open.filter((slice) => !approved.includes(slice)).map(({ id }) => id),
		...plannedIn(found),
	];
	const { trials, text } = trialsOf(found, waiting, repo);
	const stage = /^\/odin:(\S+)/.exec(next)?.[1] ?? "its proofs";
	const labels = [...approved.map(({ id }) => id), ...trials].map(
		(id) => `${slug} ${id}`,
	);
	const past = at === -1 ? slices : slices.slice(0, at);
	return {
		text: `goes on with ${slices[at]?.id ?? later} (${stage}): ${plural(approved.length, "approved slice")}, then ${text}`,
		runs_out: endOf(history, labels, from)?.toISOString() ?? null,
		asks: asksOf(found.feature, { past, trials }),
		isThin: approved.length < 2 && waiting.length === 0,
	};
};

/** What a run in the worktree would do first when the night begins. */
const dryRun = ({ path }: Found, { env, start }: At) => {
	const said: string[] = [];
	const at: RunAt = {
		cwd: path,
		env,
		say: (line) => {
			// Why no trial can stand there is no part of the stop, which asks for the yes.
			if (line.includes("cannot be built as a trial")) said.push(line);
		},
		sleep: () => {},
		now: () => start + 1000,
	};
	const { summary = "", data } = runFeature(["--dry-run"], at) as {
		readonly summary?: string;
		readonly data?: unknown;
	};
	const { stopped = null, state, next, asked } = Object(data);
	const told = [summary, ...said].join("; ").replace(/\s+/g, " ");
	return { summary: told, stopped, state, next: String(next), asked };
};

/** Why a feature stands still; with `stop`, the state of its run, when the developer's
    answer is what it waits for. */
type Still = { readonly why: string; readonly stop?: string };

/** Why the run would stop beside the other features at work, or null (run-overlap.ts). */
const heldBeside = (
	{ path, feature }: Found,
	{ here, start }: At,
): Still | null => {
	const repo = { commonDir: here.commonDir, root: path };
	if (isStarted(logAt(repo, path).root, feature.slug)) return null;
	const others = runningPaths(repo);
	const gate = gateStart(repo, {
		own: path,
		others,
		window: here,
		now: start,
	});
	if (gate.kind === "go") return null;
	return gate.kind === "depends"
		? { why: gate.reason }
		: { why: `it asks you first: ${gate.question}`, stop: gate.kind };
};

const questionOf = (asked: unknown): string =>
	(listOf(String(asked)) ?? [])
		.map((one) => String(Object(one).question))
		.join(" ") || String(asked);

/** Why a run stops at a decision of the developer: what they said to it, or what it is. */
const decisionWhy = (found: Found, summary: string): string => {
	const { path, feature } = found;
	const log = logAt({ commonDir: readRepo(path).commonDir, root: path }, path);
	const said = standingWord(path, log, feature.slug);
	// What the reviewers said, and which command records a yes, comes with the question.
	const what = summary.replace(/[,;] then odin (?:accept|approve)\b[^;]*/, "");
	if (said === null) return `it waits for you: ${what}`;
	const missing =
		said.kind === "no" && said.words === null
			? " without what to change, so no session can change it"
			: "";
	return `you said "${said.picked}" to ${said.label}${missing}; the night goes no further than that`;
};

const whyNot = (found: Found, at: At): Still | { readonly next: string } => {
	const { path } = found;
	if (path === mainOf(at.here))
		return {
			why: "it is in the main checkout, and odin run needs a linked worktree (git worktree add)",
		};
	const { summary, stopped, state, next, asked } = dryRun(found, at);
	const stop = String(state);
	if (stopped === "question") {
		const why = `its session waits for your answer: ${questionOf(asked)}`;
		return { why, stop };
	}
	if (stopped === "person") return { why: decisionWhy(found, summary), stop };
	const isAsking =
		state === UNCOMMITTED ||
		(state === INTERRUPTED && !summary.startsWith("would resume"));
	if (isAsking) return { why: summary, stop };
	if (stopped !== "dry-run") return { why: summary };
	return heldBeside(found, at) ?? { next };
};

/** The command that starts a run in the worktree at `path`, as a terminal takes it: the
    folder to give it from comes first, on a line of its own, when it is another one. Bash
    and PowerShell read both lines the same way. */
const startOf = (path: string, here: Repo): string => {
	const { command, place } = goOnCommand(path, here);
	return place === null ? command : `cd "${place}"\n${command}`;
};

/** A feature as the night finds it. */
type Look = Outlook & {
	readonly asks: readonly Ask[];
	/** Whether nothing is approved or planned beyond the slice at work. */
	readonly isThin: boolean;
	/** Whether only a place is missing, which another run may give it (run-other.ts). */
	readonly isHeld?: true;
};

const NOTHING = {
	...{ goes_on: null, why: null, start: null, runs_out: null },
	...{ asks: [], isThin: false },
};

type What = Omit<Look, "feature" | "worktree">;

/** A feature where an odin run is at work: what is left from the step of its newest session
    on. One that waits for a usage limit or a place has no time. */
const atWork = (found: Found, log: RunLog, { here, history }: At): What => {
	const at = "an odin run is at work there and";
	const turn = history.newest.get(log.file);
	const isOwn = turn?.step.label.split(" ")[0] === found.feature.slug;
	const plain = { ...NOTHING, goes_on: `${at} goes on` };
	if (turn === undefined || !isOwn) return plain;
	try {
		const from = Date.now();
		const now = { here, history: withOpen(history, turn, from), from };
		const { text, ...left } = amountFrom(found, turn.step.next, now);
		const isPaused = (log.pausedUntil() ?? 0) > from;
		const runs_out = isPaused ? null : left.runs_out;
		return { ...NOTHING, ...left, goes_on: `${at} ${text}`, runs_out };
	} catch {
		// What its plan says cannot be read: the run itself says so, and goes on or not.
		return plain;
	}
};

/** A feature where nothing runs yet. */
const atRest = (found: Found, at: At): What => {
	const { path, feature } = found;
	const step = whyNot(found, at);
	if ("next" in step) {
		const { text, ...left } = amountFrom(found, step.next, {
			...at,
			from: at.start,
		});
		const start = startOf(path, at.here);
		return { ...NOTHING, ...left, goes_on: text, start };
	}
	const { why, stop } = step;
	if (stop === undefined) return { ...NOTHING, why };
	const isDone = feature.slices.every((slice) => stoodCommit(slice) !== null);
	const isThin = isDone && plannedIn(found).length === 0;
	return { ...NOTHING, why, asks: asksOf(feature, { stop }), isThin };
};

const lookAt = (found: Found, at: At): Look => {
	const { path, feature } = found;
	const own = { feature: feature.slug, worktree: path };
	const log = logAt({ commonDir: at.here.commonDir, root: path }, path);
	if (isFollowed(log)) return { ...own, ...atWork(found, log, at) };
	try {
		return { ...own, ...atRest(found, at) };
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return { ...own, ...NOTHING, why };
	}
};

/** What the night will do, as data and as lines for the developer. */
export type Tonight = {
	readonly outlook: readonly Outlook[];
	readonly before_sleep: readonly Ask[];
	readonly lines: readonly string[];
};

/** What the night from `start` to `end` will do with each feature of the repository around
    `cwd`. */
export const outlookOf = (
	cwd: string,
	env: NodeJS.ProcessEnv,
	{ start, end }: { readonly start: Date; readonly end: Date },
): Tonight => {
	const here = readRepo(cwd);
	const history = historyOf(here.commonDir);
	const at = { here, env, start: start.getTime(), history };
	const found = featuresIn(here).map((one) => lookAt(one, at));
	const all = withinLimit(found, here);
	return {
		outlook: all.map(({ asks, isThin, isHeld, ...one }) => one),
		before_sleep: all.flatMap(({ asks }) => asks),
		lines: outlookLines(all, { history, until: end }),
	};
};

/** `all` with the features that find no place left out of what is to start: each start fills
    one, and what runs already has one. */
const withinLimit = (all: readonly Look[], here: Repo): readonly Look[] => {
	const limit = maxFeatures(here);
	let left = limit - runningPaths(here).length;
	return all.map((one) => {
		if (one.start === null || left-- > 0) return one;
		const why = `it could go on, but only ${limit} may run at once (run.max_features, 4 at most), so it waits`;
		const { asks, isThin } = one;
		const own = { feature: one.feature, worktree: one.worktree };
		return { ...own, ...NOTHING, why, asks, isThin, isHeld: true };
	});
};

type Night = { readonly history: History; readonly until: Date };

/** What the line of a feature says of its end; nothing when that is not known. */
const endText = (runsOut: string | null, { until }: Night): string => {
	if (runsOut === null) return "";
	const end = new Date(runsOut);
	return end < until
		? `; likely out of work around ${clockOf(end)} (an estimate)`
		: `; likely enough work until the night ends at ${clockOf(until)} (an estimate)`;
};

const lineOf = (
	{ feature, worktree, goes_on, why, runs_out }: Look,
	night: Night,
): string =>
	`- ${feature}: ${goes_on ?? `does not go on: ${why} (${worktree})`}${endText(runs_out, night)}`;

/** When all comes to rest, what the developer can answer now, and what more would help. */
const restLines = (
	all: readonly Look[],
	{ history, until }: Night,
): readonly string[] => {
	const namesOf = (some: readonly Look[]) => some.map((one) => one.feature);
	const moving = all.filter(({ goes_on }) => goes_on !== null);
	const ends = moving.flatMap(({ runs_out }) =>
		runs_out === null ? [] : [new Date(runs_out)],
	);
	const open = namesOf(
		all.filter((one) =>
			one.goes_on === null ? one.isHeld : one.runs_out === null,
		),
	);
	const thin = namesOf(all.filter(({ isThin }) => isThin));
	return [
		...(moving.length === 0 ? [] : stopLines(history, ends, { open, until })),
		...askLines(all.flatMap(({ asks }) => asks)),
		...(thin.length === 0
			? []
			: [
					`Nothing more is approved or planned for ${thin.join(", ")}: preparing the next slice now would give the night more to do.`,
				]),
	];
};

/** The same for the developer: a line each, then what to start. A command stands on lines of
    its own, so that it can be pasted as it is. */
const outlookLines = (
	all: readonly Look[],
	night: Night,
): readonly string[] => {
	if (all.length === 0)
		return [
			"No worktree has a feature on its branch, so nothing moves tonight: only odin run works on alone, in a linked worktree of a feature.",
		];
	const starts = all.flatMap(({ start }) => (start === null ? [] : [start]));
	const each =
		starts.length === 1
			? "Nothing moves until you start it, in a terminal that stays open:"
			: "Nothing moves until you start each of these, in a terminal of its own that stays open:";
	return [
		...all.map((one) => lineOf(one, night)),
		...restLines(all, night),
		...(starts.length === 0 ? [] : [each, ...starts]),
	];
};
