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
// Importable: outlookOf, outlookLines, Outlook, OUTLOOK_SCHEMA.

import { readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { parseFrontmatter } from "../skills/_shared/frontmatter.mjs";
import { laterSlices } from "../skills/_shared/later-slices.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { schema } from "./contract.ts";
import { type RunAt, runFeature } from "./run.ts";
import { INTERRUPTED, UNCOMMITTED } from "./run-decision.ts";
import { isFollowed, logAt, mainOf, pathsOf } from "./run-fleet.ts";
import { maxFeatures, runningPaths } from "./run-limit.ts";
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

export type Outlook = {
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
};

const TEXT_OR_NULL = schema.oneOf(schema.string(), schema.null());
export const OUTLOOK_SCHEMA = schema.array(
	schema.object({
		feature: schema.string(),
		worktree: schema.string(),
		goes_on: TEXT_OR_NULL,
		why: TEXT_OR_NULL,
		start: TEXT_OR_NULL,
	}),
);

type At = {
	/** The repository as the call sees it. */
	readonly here: Repo;
	readonly env: NodeJS.ProcessEnv;
	/** When the night begins (ms). */
	readonly start: number;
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

/** How many slices the plan of `feature` names that have no file yet. */
const plannedIn = ({ feature, home }: Found): number => {
	if (feature.intent === null) return 0;
	const text = readFileSync(join(home, feature.intent.file), "utf-8");
	const known = feature.slices.flatMap(({ id, file }) => [
		id.toLowerCase(),
		basename(file, ".md").toLowerCase(),
	]);
	return laterSlices(parseFrontmatter(text).later_slices).filter(
		(id) => !known.includes(id.toLowerCase()),
	).length;
};

/** Why the feature can have no trial, since git does not ignore its files; or null. */
const whySharedIn = ({ feature, home }: Found): string | null => {
	const files = [feature.intent, ...feature.slices].flatMap((one) =>
		one === null ? [] : [join(home, one.file)],
	);
	return files.map(whyShared).find((why) => why !== null) ?? null;
};

/** What there is to do from the step `next` on. How many trials it will be depends on what
    their readers say (run-shift.ts). */
const amountFrom = (found: Found, next: string, repo: Repo): string => {
	const { slices } = found.feature;
	const at = slices.findIndex(({ file }) => next.includes(basename(file)));
	const [, later = "the whole feature"] = /\.md["']? (\S+)$/.exec(next) ?? [];
	const left = at === -1 ? [] : slices.slice(at);
	const open = left.filter((slice) => stoodCommit(slice) === null);
	const approved = open.filter(({ approval }) => isApproved(approval));
	const waiting = open.length - approved.length + plannedIn(found);
	const shared = whySharedIn(found);
	const trials = shared === null ? Math.min(maxTrials(repo), waiting) : 0;
	const stage = /^\/odin:(\S+)/.exec(next)?.[1] ?? "its proofs";
	return `goes on with ${slices[at]?.id ?? later} (${stage}): ${plural(approved.length, "approved slice")}, then ${trials > 1 ? "up to " : ""}${plural(trials, "trial")}${shared === null ? "" : ` (${shared})`}`;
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

/** Why the run would stop beside the other features at work, or null (run-overlap.ts). */
const heldBeside = ({ path, feature }: Found, { here, start }: At) => {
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
		? gate.reason
		: `it asks you first: ${gate.question}`;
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

const whyNot = (found: Found, at: At): string | { readonly next: string } => {
	const { path } = found;
	if (path === mainOf(at.here))
		return "it is in the main checkout, and odin run needs a linked worktree (git worktree add)";
	const { summary, stopped, state, next, asked } = dryRun(found, at);
	if (stopped === "question")
		return `its session waits for your answer: ${questionOf(asked)}`;
	if (stopped === "person") return decisionWhy(found, summary);
	const isAsking =
		state === UNCOMMITTED ||
		(state === INTERRUPTED && !summary.startsWith("would resume"));
	if (stopped !== "dry-run" || isAsking) return summary;
	return heldBeside(found, at) ?? { next };
};

/** The command that starts a run in the worktree at `path`, as a terminal takes it: the
    folder to give it from comes first, on a line of its own, when it is another one. Bash
    and PowerShell read both lines the same way. */
const startOf = (path: string, here: Repo): string => {
	const { command, place } = goOnCommand(path, here);
	return place === null ? command : `cd "${place}"\n${command}`;
};

const lookAt = (found: Found, at: At): Outlook => {
	const { path, feature } = found;
	const { here } = at;
	const own = { feature: feature.slug, worktree: path };
	const log = logAt({ commonDir: here.commonDir, root: path }, path);
	if (isFollowed(log))
		return {
			...own,
			goes_on: "an odin run is at work there and goes on",
			...{ why: null, start: null },
		};
	try {
		const step = whyNot(found, at);
		const start = startOf(path, here);
		return typeof step === "string"
			? { ...own, goes_on: null, why: step, start: null }
			: {
					...own,
					goes_on: amountFrom(found, step.next, here),
					why: null,
					start,
				};
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return { ...own, goes_on: null, why, start: null };
	}
};

/** What the night will do with each feature of the repository around `cwd`. */
export const outlookOf = (
	cwd: string,
	env: NodeJS.ProcessEnv,
	start: Date,
): readonly Outlook[] => {
	const here = readRepo(cwd);
	const at = { here, env, start: start.getTime() };
	const all = featuresIn(here).map((found) => lookAt(found, at));
	return withinLimit(all, here);
};

/** `all` with the features that find no place left out of what is to start: each start fills
    one, and what runs already has one. */
const withinLimit = (
	all: readonly Outlook[],
	here: Repo,
): readonly Outlook[] => {
	const limit = maxFeatures(here);
	let left = limit - runningPaths(here).length;
	return all.map((one) => {
		if (one.start === null || left-- > 0) return one;
		const why = `it could go on, but only ${limit} may run at once (run.max_features, 4 at most), so it waits`;
		return { ...one, goes_on: null, why, start: null };
	});
};

const lineOf = ({ feature, worktree, goes_on, why }: Outlook): string =>
	`- ${feature}: ${goes_on ?? `does not go on: ${why} (${worktree})`}`;

/** The same for the developer: a line each, then what to start. A command stands on lines of
    its own, so that it can be pasted as it is. */
export const outlookLines = (all: readonly Outlook[]): readonly string[] => {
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
		...all.map(lineOf),
		...(starts.length === 0 ? [] : [each, ...starts]),
	];
};
