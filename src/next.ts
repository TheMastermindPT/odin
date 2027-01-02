// next.ts: `odin next [--feature <slug>] [--slice <id>] [--brief <path>]`, the one
// next step for the current branch's feature, slice or briefs, and why (odin-next-v1).
// It reads files and records only (next-read.ts), never agent prose, and writes
// nothing. The scope is next-scope.ts's, the walk through a feature next-walk.ts's, the
// rows that judge a slice and what follows it next-state.ts's.
//
// Exit 0: a script (`who: command`, an odin command) or a fresh agent session (`who:
// agent`, a skill call) takes the step. Exit 1: a person acts (approve, accept, answer,
// settle a failed gate, or answer what no record shows); `next` is `none (...)`, and
// `data.decision_notes` lists what the proofs cannot settle and that person must see before
// they accept (proof-read.ts), after what a night chose without them (night-notes.ts); empty
// for any other step.
// Exit 2: broken, odin next cannot read or tell (data null; `next` says what to settle).
// `--suppose-accepted` and `--suppose-approved <slice>` ask what would come next if the
// developer had said yes: to every slice that is proven, with clear reviews, and to the
// finished contract of that slice. It stays a question: nothing is written, no other
// command knows of it, and a `supposed: ` diagnostic names each slice it was needed for. A
// slice whose contract is only supposed approved is never supposed accepted, but for one
// that `--suppose-trial <slice>` names: that asks both of it, once it is proven.
// A pending handoff never chooses the step: when it names another, a `handoff: says
// <x>; records say <y>` diagnostic is added. It is an action command (no verdict).
//
// Importable: nextCommand, nextResult.

import type { OpenAsk } from "../skills/_shared/asks.mjs";
import { askingOnce } from "../skills/_shared/git-once.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	brokenResult,
	type Command,
	type CommandResult,
	schema,
} from "./contract.ts";
import type { Call, Where } from "./next-parts.ts";
import { readNext } from "./next-read.ts";
import { nextOf } from "./next-scope.ts";
import { type Step, step as stepOf, Unsure } from "./next-state.ts";
import {
	type NightAsk,
	nightLead,
	nightNotes,
	waitingChoices,
} from "./night-notes.ts";
import {
	type FeatureView,
	isTrial,
	type SliceView,
	stoodCommit,
} from "./status-artifacts.ts";

const USAGE =
	"odin next [--feature <slug>] [--slice <id>] [--brief <path>] [--suppose-accepted] [--suppose-approved <slice>]... [--suppose-trial <slice>]...";

const TEXT_OR_NULL = schema.oneOf(schema.string(), schema.null());
const LIST = schema.array(schema.string());

const NUMBERS = schema.array(schema.integer());

const ALWAYS = {
	scope: schema.oneOfValues(["feature", "design", "briefs", "none"]),
	feature: TEXT_OR_NULL,
	slice: TEXT_OR_NULL,
	contract: TEXT_OR_NULL,
	slice_file: TEXT_OR_NULL,
	lane: schema.oneOfValues(["fast", "normal"]),
	lane_from: LIST,
	stage: schema.oneOfValues([
		"start",
		"discover",
		"research",
		"design",
		"implement",
		"deep-review",
		"validate",
		"pr",
	]),
	state: schema.string(),
	who: schema.oneOfValues(["command", "agent", "human"]),
	reason: schema.string(),
	gate: schema.oneOf(
		schema.object({
			name: schema.string(),
			state: schema.oneOfValues([
				"pending",
				"passed",
				"failed",
				"broken",
				"stale",
				"awaiting",
				"void",
				"unknown",
			]),
			evidence: LIST,
		}),
		schema.null(),
	),
	decision_notes: LIST,
};

const DATA_SCHEMA = schema.object(
	{
		...ALWAYS,
		/** Only when a product choice of the night waits (night-notes.ts). */
		night_choices: schema.object({ open: NUMBERS, turned: NUMBERS }),
		/** Only after a night that worked on the feature: what the question begins with. */
		night_lead: schema.string(),
	},
	Object.keys(ALWAYS),
);

const parse = (args: readonly string[]): Call => {
	const { values, positionals } = parseCall(args, {
		feature: { type: "string" },
		slice: { type: "string" },
		brief: { type: "string" },
		"suppose-accepted": { type: "boolean" },
		"suppose-approved": { type: "string", multiple: true },
		"suppose-trial": { type: "string", multiple: true },
	});
	requirePositionals(positionals, 0, "nothing");
	const { feature, slice, brief } = values;
	const accepted = values["suppose-accepted"] === true;
	const trials = values["suppose-trial"] ?? [];
	const approved = [...(values["suppose-approved"] ?? []), ...trials];
	return { feature, slice, brief, suppose: { accepted, approved, trials } };
};

type Told = {
	readonly notes: readonly string[];
	/** What the slice does and how to try it. */
	readonly night_lead?: string;
	/** The numbers of the product choices that come before the developer's yes. */
	readonly night_choices?: {
		readonly open: readonly number[];
		readonly turned: readonly number[];
	};
};

const NOTHING_TOLD: Told = { notes: [] };

/** The slices of `feature` that a person's step is about: the one of the step, those whose
    approval it asks, or every one not accepted yet. */
const slicesAsked = (
	{ slices }: FeatureView,
	where: Where,
	{ gate }: Step,
): readonly SliceView[] => {
	const asked = slices.filter(({ id, file }) =>
		gate?.name === "approval"
			? gate.evidence.some((line) => line.startsWith(`${file}: `))
			: id === where.slice,
	);
	return asked.length > 0
		? asked
		: slices.filter((slice) => stoodCommit(slice) === null);
};

/** The notes on `ask`, and what the question begins with while `branch` is checked out. By
    day, with nothing of a night to tell and no trial in the feature, the question stays as
    it was. */
const notesTold = (ask: NightAsk, branch: string): Told => {
	const notes = nightNotes(ask);
	const isOfNight = notes.length > 0 || ask.feature.slices.some(isTrial);
	const lead = isOfNight ? nightLead(ask, branch) : null;
	return lead === null ? { notes } : { notes, night_lead: lead };
};

/** What the night chose for the slices that a person's step is about (night-notes.ts). */
const nightTold = (
	{ read, root, home, commonDir, commitOf, head }: ReturnType<typeof readNext>,
	where: Where,
	step: Step,
): Told => {
	const { features } = read.parts;
	const all: readonly FeatureView[] = Array.isArray(features) ? features : [];
	const feature = all.find(({ slug }) => slug === where.feature);
	if (feature === undefined) return NOTHING_TOLD;
	const slices = slicesAsked(feature, where, step);
	const branch = slices.length === 1 ? slices[0]?.build_branch : undefined;
	const built = branch === undefined ? null : commitOf(`refs/heads/${branch}`);
	const about = { commonDir, root, home, feature, slices };
	const ask = { ...about, tip: built ?? head };
	const { open, turned } = waitingChoices(ask);
	const told = notesTold(ask, read.repo.facts.branch);
	if (open.length + turned.length === 0) return told;
	const numbers = (choices: typeof open) => choices.map(({ n }) => n);
	const night_choices = { open: numbers(open), turned: numbers(turned) };
	return { ...told, night_choices };
};

/** `found`, or while a product choice of the night waits, the developer's word on that in
    place of a step that leads to the pull request: no other question comes after it. */
const beforePr = (
	found: Step,
	{
		night_choices: { open, turned } = { open: [], turned: [] },
	}: Omit<Told, "notes">,
): Step => {
	const numbers = [...open, ...turned].map((n) => `#${n}`).join(", ");
	if (numbers === "" || !found.next.includes("/odin:pr ")) return found;
	return stepOf({
		state: "night-choice",
		stage: found.stage,
		next: `none (the developer settles what the night chose for them, ${numbers}, before any pull request: odin run asks it, one at a time)`,
		reason: `a product choice of the night waits for the developer (${numbers})`,
		gate: null,
	});
};

/** The handoff's own step, when one is pending and names another than `next`. */
const handoffLine = (
	handoff: ReturnType<typeof readNext>["read"]["observed"]["handoff"],
	next: string,
): string[] => {
	if (handoff.status !== "pending") return [];
	const says = handoff.artifact
		? `${handoff.next} ${handoff.artifact}`
		: handoff.next;
	return says === next ? [] : [`handoff: says ${says}; records say ${next}`];
};

/** `odin next ...args` in `cwd`, where an open question that `isPassed` holds for does
    not come before the step (run-panels.ts). It only reads, so each question is asked of git
    once; `odin run` calls it again after every step, and each call asks anew. */
export const nextResult = (
	args: readonly string[],
	cwd: string,
	isPassed: (ask: OpenAsk) => boolean = () => false,
): CommandResult => askingOnce(() => resultOf(args, cwd, isPassed));

const resultOf = (
	args: readonly string[],
	cwd: string,
	isPassed: (ask: OpenAsk) => boolean,
): CommandResult => {
	const call = parse(args);
	try {
		const reads = readNext(cwd);
		const {
			where,
			step: found,
			context,
			leftOut,
		} = nextOf(reads, call, isPassed);
		const isAsked = found.who === "human";
		const { notes, ...night } = isAsked
			? nightTold(reads, where, found)
			: NOTHING_TOLD;
		const step = beforePr(found, night);
		// `next` is the envelope's own field: data carries the rest of the step.
		const { next: _next, ...told } = step;
		return {
			status: "ok",
			exitCode: step.who === "human" ? 1 : 0,
			summary: `next: ${step.state}: ${step.reason}`,
			data: {
				...where,
				...told,
				decision_notes: isAsked ? [...notes, ...reads.decisionNotes] : [],
				...night,
			},
			diagnostics: [
				...leftOut,
				...reads.notes,
				...handoffLine(reads.read.observed.handoff, step.next),
			],
			context,
			next: step.next,
		};
	} catch (error) {
		if (!(error instanceof Unsure)) return brokenResult(error, USAGE);
		return {
			status: "broken",
			summary: error.message,
			diagnostics: [...error.detail],
			next: error.next,
		};
	}
};

export const nextCommand: Command = {
	name: "next",
	summary:
		"Name the one next step for this branch's feature or slice, and why, from files and records only.",
	usage: USAGE,
	judges: false,
	dataSchema: DATA_SCHEMA,
	run: (args, { cwd }) => nextResult(args, cwd),
};
