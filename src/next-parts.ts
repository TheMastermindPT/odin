// next-parts.ts: what the scopes of `odin next` share (odin-next-v1): the `where` of a
// step (scope, feature, slice, contract, slice file, lane and its signals), status's
// own approval stop over the scope's files alone (status-next.ts nextStep, in its
// words: a reconcile is an Unsure; re-approve, approve and draft are stops; a draft
// feature folder is slice-owed; a text that could not be recorded is contract-invalid, a
// session's step, before anyone is asked), build-owed, the base of a first slice
// (call-context.ts integrationBase) and the preflight call that names a built slice.
//
// Importable: Where, Placed, Call, Suppose, ASK_WITH, SUPPOSED, TRIAL_NOTE, NORMAL, placed, statusStop, buildOwed, noCommitPast,
// firstBase,
// laterSlice, preflightCall.

import { basename } from "node:path";
import { shellLine } from "../skills/_shared/shell-word.mjs";
import { integrationBase } from "./call-context.ts";
import { nameDefault } from "./integration-refs.ts";
import type { Lane, NextReads } from "./next-read.ts";
import {
	BASE_MARK,
	type Step,
	short,
	step,
	Unsure,
	unsure,
} from "./next-state.ts";
import { statusNext } from "./next-step.ts";
import type { startPastOthers } from "./slice-start.ts";
import type { BriefView, FeatureView, SliceView } from "./status-artifacts.ts";
import {
	approvalOwed,
	coveredWith,
	type Next,
	nextStep,
} from "./status-next.ts";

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
	/** What the caller asks to suppose, which no record says (next.ts). */
	readonly suppose?: Suppose;
};

/** A question, never a state: what would come next if the developer had said yes. */
export type Suppose = {
	/** A slice whose gates pass and whose reviews are clear counts as accepted. */
	readonly accepted: boolean;
	/** These slices' finished contracts count as approved. */
	readonly approved: readonly string[];
	/** Those of them that count as accepted too, once they are proven. */
	readonly trials: readonly string[];
};

/** How the agent asks for an acceptance that is void, at the end of `next`. `odin run` asks
    it itself and leaves this out. */
export const ASK_WITH =
	"; ask with odin accept --check, one call for each commit and the questions in one panel";

/** How the note begins that says what was supposed. */
export const SUPPOSED = "supposed: ";
/** And, after that, how the one about a contract does. */
export const TRIAL_NOTE = "the contract of ";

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

/** The slice files that a yes to `next` covers beside the intent, and what they wait for. */
const besideIntent = (next: Next, feature: FeatureView | null): string[] =>
	coveredWith(next.target, feature).map(
		(slice) => `${slice.file}: ${approvalOwed(slice)}`,
	);

/** The step for `next`; the evidence of an approval names every file that a yes covers,
    the one that `next` is about first. */
const statusStep = (next: Next, feature: FeatureView | null): Step => {
	const sliceOwed = next.action === "draft" && !next.target?.endsWith(".md");
	const evidence =
		next.target === null
			? []
			: [`${next.target}: ${next.action}`, ...besideIntent(next, feature)];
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

/** A session's repair of a contract before anyone is asked to approve it. What is wrong is
    in the reason, without line numbers, so a session that repairs nothing leaves the same
    step wherever it wrote, and `odin run` stops there. */
const repairStep = (next: Next): Step =>
	step({
		state: "contract-invalid",
		stage: "design",
		next: statusNext(next),
		reason: next.reason,
		gate: { name: "contract", state: "failed", evidence: [next.reason] },
	});

/** Status's own step for these files (nextStep), when it is an approval stop, the repair
    before one, or a missing slice; a reconcile is an Unsure. */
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
	if (next.action === "contract-invalid") return repairStep(next);
	return STATUS_ACTIONS.has(next.action) ? statusStep(next, feature) : null;
};

export const buildOwed = (file: string, why: string): Step =>
	step({
		state: "build-owed",
		stage: "implement",
		next: `/odin:implement ${file}`,
		reason: why,
		gate: { name: "build", state: "pending", evidence: [why] },
	});

/** Why the build is owed where no commit is past `base`, and what to run when the work is
    there all the same, on the target branch itself: `preflight`, which names the base. */
export const noCommitPast = (
	what: string,
	base: string,
	preflight: string,
): string =>
	`${what} has no commit past its base ${short(base)}; when the target branch already holds its work, run ${preflight}`;

/** What the record says of the work a first slice (or a flat design) has at its
    candidate. */
export type FirstWork = {
	/** True when a gate judged it. */
	readonly isBuilt: () => boolean;
	/** The base its newest preflight ran on, or null. */
	readonly ranOn: () => string | null;
	/** The preflight call of the work, its base left to fill in. */
	readonly preflight: () => string;
	/** Where the work starts when accepted slices of other features lie past `base`
	    (slice-start.ts startPastOthers), or null. */
	readonly pastOthers: (base: string) => ReturnType<typeof startPastOthers>;
};

/** The base a preflight of the work ran on, which is then told, or null. */
const ranBase = (r: NextReads, { ranOn }: FirstWork): string | null => {
	const base = ranOn();
	if (base !== null)
		r.notes.add(
			`${BASE_MARK}${short(base)}, the one the last preflight ran on`,
		);
	return base;
};

/** The base when git tells none: in a repository without a target the one a preflight ran
    on, else a stop with what a person does. Targets that went apart, or a git that failed,
    stop whatever is on record. */
const withoutTarget = (
	r: NextReads,
	found: Extract<ReturnType<typeof integrationBase>, { why: string }>,
	work: FirstWork,
): string => {
	if (found.hasNoRef !== true)
		throw unsure(
			found.why,
			"a person settles it in git (pull or push main to bring main and origin/HEAD together), then runs odin next again",
			found.detail,
		);
	const ran = ranBase(r, work);
	if (ran !== null) return ran;
	throw unsure(found.why, nameDefault(r.root, work.preflight()));
};

/** The base a first slice (or a flat design) at `candidate` is judged against; noted
    when another one was passed over. Where git tells none (no integration ref, or work on
    the default branch itself), the one its own preflight ran on; without that, the
    candidate itself, as work not built yet. That too when
    an unpushed `main` (or an `origin/HEAD` not pulled) holds all of it and it is not
    `isBuilt`: a new branch made there has only that branch's own commits. On a branch that
    holds another feature too, the work starts after what was accepted of that one. */
export const firstBase = (
	r: NextReads,
	candidate: string,
	work: FirstWork,
): string => {
	const found = integrationBase({ root: r.root, candidate });
	if ("why" in found) return withoutTarget(r, found, work);
	if (found.sha === candidate) return ranBase(r, work) ?? candidate;
	if (found.isHeld === true && !work.isBuilt()) return candidate;
	const start = work.pastOthers(found.sha);
	if (start !== null) {
		r.notes.add(
			`${BASE_MARK}${short(start.sha)}, where slice ${start.after} of this branch was accepted`,
		);
		return start.sha;
	}
	if (found.passed !== undefined)
		r.notes.add(
			`${BASE_MARK}${short(found.sha)}, the merge-base with ${found.refs[0]}${found.passed}`,
		);
	return found.sha;
};

/** The name of `slice`'s file, without `.md`. */
const fileName = ({ file }: SliceView): string => basename(file, ".md");

/** The first slice the intent of `feature` plans (`later_slices`) that has no slice file,
    or null; an Unsure when the field cannot be read. An id may be written as the slice's
    id or as its file name (`02-s2`), which some id could be as well. */
export const laterSlice = (
	r: Pick<NextReads, "laterSlicesOf">,
	{ intent, slices }: FeatureView,
): string | null => {
	if (intent === null) return null;
	const known = new Set(
		slices.flatMap((s) => [s.id, fileName(s)]).map((id) => id.toLowerCase()),
	);
	const planned = r.laterSlicesOf(intent.file);
	return planned.find((id) => !known.has(id.toLowerCase())) ?? null;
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
