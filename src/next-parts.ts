// next-parts.ts: what the scopes of `odin next` share (odin-next-v1): the `where` of a
// step (scope, feature, slice, contract, slice file, lane and its signals), status's
// own approval stop over the scope's files alone (status-next.ts nextStep, in its
// words: a reconcile is an Unsure; re-approve, approve and draft are stops; a draft
// feature folder is slice-owed), build-owed, the base of a first slice
// (call-context.ts integrationBase) and the preflight call that names a built slice.
//
// Importable: Where, Placed, Call, NORMAL, placed, statusStop, buildOwed, firstBase,
// preflightCall.

import { shellLine } from "../skills/_shared/shell-word.mjs";
import { integrationBase, olderText } from "./call-context.ts";
import type { Lane, NextReads } from "./next-read.ts";
import { type Step, short, step, Unsure, unsure } from "./next-state.ts";
import { statusNext } from "./next-step.ts";
import type { BriefView, FeatureView } from "./status-artifacts.ts";
import { type Next, nextStep } from "./status-next.ts";

export type Where = {
	readonly scope: "feature" | "design" | "briefs" | "none";
	readonly feature: string | null;
	readonly slice: string | null;
	readonly contract: string | null;
	readonly slice_file: string | null;
	readonly lane: "fast" | "normal";
	readonly lane_from: readonly string[];
};

/** A step and where it is. */
export type Placed = { readonly step: Step; readonly where: Where };

export type Call = {
	readonly feature?: string | undefined;
	readonly slice?: string | undefined;
	readonly brief?: string | undefined;
};

export const NORMAL: Lane = { fast: false, from: [] };

export const placed = (
	where: Partial<Where> & Pick<Where, "scope">,
	lane: Lane = NORMAL,
): Where => ({
	feature: null,
	slice: null,
	contract: null,
	slice_file: null,
	...where,
	lane: lane.fast ? "fast" : "normal",
	lane_from: lane.from,
});

const STATUS_ACTIONS = new Set(["re-approve", "approve", "draft"]);

const ARTIFACT_ROOTS = new Set([".odin/artifacts", ".odin/artifacts/features"]);

/** Whether a broken part status read is about the scope's files. */
const inScopeOf =
	(feature: FeatureView | null, briefs: readonly BriefView[]) =>
	(target: string): boolean => {
		if (feature === null) return briefs.some((b) => b.file === target);
		// A whole path segment: `alpha2/...` is never inside `alpha`.
		const inside =
			target === feature.path || target.startsWith(`${feature.path}/`);
		return inside || ARTIFACT_ROOTS.has(target);
	};

const statusStep = (next: Next): Step => {
	const sliceOwed = next.action === "draft" && !next.target?.endsWith(".md");
	const evidence =
		next.target === null ? [] : [`${next.target}: ${next.action}`];
	return step({
		state: sliceOwed ? "slice-owed" : next.action,
		stage: "design",
		next: statusNext(next),
		reason: next.reason,
		gate: {
			name: "approval",
			state: sliceOwed ? "pending" : "awaiting",
			evidence,
		},
	});
};

/** Status's own step for these files (nextStep), when it is an approval stop or a
    missing slice; a reconcile is an Unsure. */
export const statusStop = (
	r: NextReads,
	feature: FeatureView | null,
	briefs: readonly BriefView[],
): Step | null => {
	const inScope = inScopeOf(feature, briefs);
	const next = nextStep({
		branch: r.branch,
		broken: r.read.observed.broken.filter((b) => inScope(b.target)),
		feature,
		briefs,
		handoff: { status: "none" },
		drafts: 0,
	});
	if (next.action === "reconcile")
		throw new Unsure(next.reason, statusNext(next));
	return STATUS_ACTIONS.has(next.action) ? statusStep(next) : null;
};

export const buildOwed = (file: string, why: string): Step =>
	step({
		state: "build-owed",
		stage: "implement",
		next: `/odin:implement ${file}`,
		reason: why,
		gate: { name: "build", state: "pending", evidence: [why] },
	});

/** The base a first slice (or a flat design) at `candidate` is judged against; noted
    when another, older one was passed over. */
export const firstBase = (r: NextReads, candidate: string): string => {
	const found = integrationBase({ root: r.root, candidate });
	if ("why" in found)
		throw unsure(
			found.why,
			"a person settles it in git (pull or push main to bring main and origin/HEAD together), then runs odin next again",
			[...(found.detail ?? [])],
		);
	if (found.older !== undefined)
		r.notes.add(
			`base: ${short(found.sha)}, the merge-base with ${found.refs[0]}${olderText(found.older)}`,
		);
	return found.sha;
};

/** The preflight call naming `file` (and its contract `slice`, when the caller named
    one) at base..candidate. */
export const preflightCall = (
	file: string,
	range: {
		readonly base: string;
		readonly candidate: string;
		readonly slice?: string | undefined;
	},
): string =>
	shellLine([
		"odin",
		"preflight",
		"--slice-file",
		file,
		...(range.slice === undefined ? [] : ["--slice", range.slice]),
		"--base",
		range.base,
		"--candidate",
		range.candidate,
	]);
