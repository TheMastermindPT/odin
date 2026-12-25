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
// they accept (proof-read.ts); empty for any other step.
// Exit 2: broken, odin next cannot read or tell (data null; `next` says what to settle).
// A pending handoff never chooses the step: when it names another, a `handoff: says
// <x>; records say <y>` diagnostic is added. It is an action command (no verdict).
//
// Importable: nextCommand, nextResult.

import type { OpenAsk } from "../skills/_shared/asks.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	brokenResult,
	type Command,
	type CommandResult,
	schema,
} from "./contract.ts";
import type { Call } from "./next-parts.ts";
import { readNext } from "./next-read.ts";
import { nextOf } from "./next-scope.ts";
import { Unsure } from "./next-state.ts";

const USAGE = "odin next [--feature <slug>] [--slice <id>] [--brief <path>]";

const TEXT_OR_NULL = schema.oneOf(schema.string(), schema.null());
const LIST = schema.array(schema.string());

const DATA_SCHEMA = schema.object({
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
});

const parse = (args: readonly string[]): Call => {
	const { values, positionals } = parseCall(args, {
		feature: { type: "string" },
		slice: { type: "string" },
		brief: { type: "string" },
	});
	requirePositionals(positionals, 0, "nothing");
	return values;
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
    not come before the step (run-panels.ts). */
export const nextResult = (
	args: readonly string[],
	cwd: string,
	isPassed: (ask: OpenAsk) => boolean = () => false,
): CommandResult => {
	const call = parse(args);
	try {
		const reads = readNext(cwd);
		const { where, step, context, leftOut } = nextOf(reads, call, isPassed);
		// `next` is the envelope's own field: data carries the rest of the step.
		const { next: _next, ...told } = step;
		return {
			status: "ok",
			exitCode: step.who === "human" ? 1 : 0,
			summary: `next: ${step.state}: ${step.reason}`,
			data: {
				...where,
				...told,
				decision_notes: step.who === "human" ? [...reads.decisionNotes] : [],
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
