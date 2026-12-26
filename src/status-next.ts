// status-next.ts — the one next action `odin status` names, derived only from what it read,
// in a fixed precedence (the first that applies wins):
//   1. reconcile   something could not be read or told (a corrupt sidecar, a tampered
//                  approved copy, an unreadable file, queue, handoff or session state), or
//                  two observed states disagree (a slice approved under an intent that is
//                  not, a feature with slices but no intent.md, a pending handoff whose
//                  artifact changed or that was written on another branch);
//   2. re-approve  an approved file changed beyond the append-only rule: re-approve or
//                  revise it, never implement it;
//   3. approve     a file in review or ready with no approval yet;
//      Before 2 and 3 comes contract-invalid when `odin approve record` would refuse a
//      contract of that file, or of a slice that waits beside the intent: a session
//      repairs it first (a feature's files only);
//   4. draft       a file still in progress with no approval: finish it first (nothing
//                  here counts as progress);
//   5. handoff     a pending handoff written on this branch whose artifact is as it was:
//                  the step the last stage handed on (its skill and its artifact);
//   6. draft or    the current feature's approved intent has no slice file yet (draft
//      implement   its first slice), or an unfinished slice is approved (implement the
//                  first unfinished slice, as `odin next` does; in the fast lane a built
//                  and proven one that waits for its acceptance is passed);
//   7. draft       an active flat brief nobody approves (an unfinished discover or
//                  research brief), or an approved one whose status is not ready yet;
//   8. issue       pending odin issue drafts;
//   9. next        every slice of the current feature is finished: `odin next`, which reads
//                  what comes after them (a planned slice, a review, the validation);
//  10. start       nothing in progress: the plugin's entry skills.
// On a detached HEAD, after step 1, the only step is `checkout`: whose step it is cannot be
// told, as `odin next` says.
// The current feature here is one that names the branch: one shown only as the most
// recently changed gives no step, as in `odin next`, and neither does a flat brief of
// another branch; the start step names it.
// Steps 2-4 look at the current feature (intent, then slices in order) and then the
// active flat briefs. A drifted handoff, or one from another branch, is a reconcile
// (step 1), never a handoff. Slices that are already accepted (or marked done with no
// acceptance state saying otherwise) are skipped, and when every slice is finished step 6
// yields nothing so status moves on to flat briefs, issue drafts or `odin next`.
// `data.next` is `{ action, reason, target }`: the step above, one readable line, and the
// file or feature folder it names (null when none).

import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Handoff } from "./status-activity.ts";
import {
	type BriefView,
	type Broken,
	type FeatureView,
	type FileView,
	isApproved,
	isFinished,
	type SliceView,
	sliceInTurn,
} from "./status-artifacts.ts";

export const NEXT_ACTIONS = [
	"reconcile",
	"checkout",
	"contract-invalid",
	"re-approve",
	"approve",
	"draft",
	"handoff",
	"implement",
	"issue",
	"next",
	"start",
] as const;
type NextAction = (typeof NEXT_ACTIONS)[number];

export type Next = {
	readonly action: NextAction;
	/** One readable line: what to do and why. */
	readonly reason: string;
	readonly target: string | null;
};

export type Observed = {
	readonly branch: string;
	readonly broken: readonly Broken[];
	readonly feature: FeatureView | null;
	/** Why nothing is in progress here, when a feature or brief is on another branch. */
	readonly elsewhere?: string;
	/** True when HEAD is on no branch: whose step it is cannot be told. */
	readonly isDetached?: boolean;
	readonly briefs: readonly BriefView[];
	readonly handoff: Handoff;
	readonly drafts: number;
	/** Whether the lane goes on past a slice without its acceptance; absent for never. */
	readonly isPassed?: (slice: SliceView) => boolean;
};

/** The statuses of a plan that is written and only lacks its approval. */
export const IN_REVIEW: ReadonlySet<unknown> = new Set(["in-review", "ready"]);

/** The plugin's skills a fresh start may name, when the plugin has them. */
const ENTRY_SKILLS = ["discover", "diagnose"];

const hasSkill = (name: string): boolean =>
	existsSync(
		fileURLToPath(new URL(`../skills/${name}/SKILL.md`, import.meta.url)),
	);

const statusText = (view: FileView | BriefView): string =>
	typeof view.status === "string" ? view.status : "no status";

/** Where the current feature's states contradict each other. */
export const featureConflicts = (feature: FeatureView | null): Broken[] => {
	if (feature === null) return [];
	if (feature.intent === null)
		return feature.slices.length > 0
			? [
					{
						target: feature.path,
						reason: "it has slices but no intent.md",
					},
				]
			: [];
	if (feature.intent.approval !== "none") return [];
	return feature.slices
		.filter((slice) => isApproved(slice.approval))
		.map((slice) => ({
			target: slice.file,
			reason: "it is approved but intent.md is not approved",
		}));
};

const handoffConflicts = (handoff: Handoff, branch: string): Broken[] => {
	if (handoff.status !== "pending") return [];
	const target = handoff.artifact ?? "the pending handoff";
	if (handoff.drift !== null)
		return [
			{
				target,
				reason: `the pending handoff's artifact is ${handoff.drift} since ${handoff.time ?? "it was written"}`,
			},
		];
	if (handoff.branch !== null && handoff.branch !== branch)
		return [
			{
				target,
				reason: `the pending handoff was written on ${handoff.branch}`,
			},
		];
	return [];
};

/** Everything status cannot reconcile on its own: broken parts, then disagreements. */
export const toReconcile = (observed: Observed): Broken[] => [
	...observed.broken,
	...featureConflicts(observed.feature),
	...handoffConflicts(observed.handoff, observed.branch),
];

type Approvable =
	| FileView
	| (BriefView & {
			readonly approval: FileView["approval"];
			readonly contract_faults?: undefined;
	  });

const approvables = (observed: Observed): Approvable[] => [
	...(observed.feature?.intent ? [observed.feature.intent] : []),
	...(observed.feature?.slices ?? []),
	...observed.briefs.flatMap((brief) =>
		brief.approval ? [{ ...brief, approval: brief.approval }] : [],
	),
];

const step = (
	action: NextAction,
	reason: string,
	target: string | null,
): Next => ({
	action,
	reason,
	target,
});

/** What `file` waits for: `re-approve`, `approve`, or `draft` while it is not finished;
    null when no approval of it is owed. */
export const approvalOwed = (
	file: Approvable,
): "re-approve" | "approve" | "draft" | null => {
	if (file.approval === "reopens") return "re-approve";
	if (file.approval !== "none") return null;
	return IN_REVIEW.has(statusText(file)) ? "approve" : "draft";
};

/** The files of `feature` that one yes to `file` covers: with the intent, the slices that
    wait for an approval too (run-asked.ts). A draft is not finished, so it waits for more
    than a yes. */
export const coveredWith = (
	file: string | null,
	feature: FeatureView | null,
): readonly SliceView[] =>
	feature === null || file !== feature.intent?.file
		? []
		: feature.slices.filter(
				(slice) => !["draft", null].includes(approvalOwed(slice)),
			);

/** The repair before the approval of `file`, when `odin approve record` would refuse a
    contract that the yes covers. Only a feature's files say so (status-artifacts.ts). */
const repairStep = (
	file: Approvable,
	feature: FeatureView | null,
): Next | null => {
	const asked: readonly Approvable[] = [
		file,
		...coveredWith(file.file, feature),
	];
	const [repair] = asked.flatMap(({ file: at, contract_faults: faults }) =>
		faults === undefined ? [] : [{ at, faults }],
	);
	if (repair === undefined) return null;
	return step(
		"contract-invalid",
		`repair ${repair.at} before anyone approves it: ${repair.faults.join("; ")}`,
		repair.at,
	);
};

const approvalStep = (observed: Observed): Next | null => {
	const files = approvables(observed);
	const owing = (what: ReturnType<typeof approvalOwed>) =>
		files.find((file) => approvalOwed(file) === what);
	const changed = owing("re-approve");
	const asked = changed ?? owing("approve");
	const repair = asked ? repairStep(asked, observed.feature) : null;
	if (repair) return repair;
	if (changed)
		return step(
			"re-approve",
			`re-approve or revise ${changed.file} (odin approve check ${changed.file}, or /odin:revise); do not implement it`,
			changed.file,
		);
	const review = owing("approve");
	if (review)
		return step(
			"approve",
			`approve ${review.file} (odin approve record ${review.file} once the developer agrees)`,
			review.file,
		);
	const draft = owing("draft");
	if (draft)
		return step(
			"draft",
			`finish ${draft.file} (status: ${statusText(draft)}), then approve it`,
			draft.file,
		);
	return null;
};

const featureStep = ({
	feature,
	isPassed = () => false,
}: Observed): Next | null => {
	if (feature === null || !isApproved(feature.intent?.approval)) return null;
	if (feature.slices.length === 0) {
		const folder = feature.path;
		return step(
			"draft",
			`write the first slice of ${feature.slug} (/odin:design)`,
			folder,
		);
	}
	const next = sliceInTurn(feature.slices, isPassed);
	if (next === undefined) return null;
	return isApproved(next.approval)
		? step("implement", `/odin:implement ${next.file}`, next.file)
		: null;
};

/** A pending handoff that holds: as written, on this branch (anything else is a
    reconcile, step 1, already taken). */
const handoffStep = (handoff: Handoff): Next | null => {
	if (handoff.status !== "pending") return null;
	const on = handoff.artifact ? ` ${handoff.artifact}` : "";
	const from = handoff.time ? ` from ${handoff.time}` : "";
	return step(
		"handoff",
		`${handoff.next}${on} (the pending handoff${from})`,
		handoff.artifact,
	);
};

/** The first active flat brief, when nothing above named a step. */
const briefStep = (briefs: readonly BriefView[]): Next | null => {
	const brief = briefs[0];
	return brief
		? step(
				"draft",
				`finish ${brief.file} (status: ${statusText(brief)})`,
				brief.file,
			)
		: null;
};

const draftsWord = (n: number): string =>
	`${n} pending odin issue draft${n === 1 ? "" : "s"}`;

/** What comes after the last slice is `odin next`'s to say: status reads no reviews. */
const finishedStep = (feature: FeatureView | null): Next | null =>
	feature !== null && isFinished(feature)
		? step(
				"next",
				`odin next (every slice of ${feature.slug} is finished: it says what comes after them)`,
				feature.path,
			)
		: null;

const startStep = (why = "nothing in progress"): Next => {
	const skills = ENTRY_SKILLS.filter(hasSkill).map((name) => `/odin:${name}`);
	const start = skills.length > 0 ? `: start with ${skills.join(" or ")}` : "";
	return step("start", `${why}${start}`, null);
};

/** The next action for what status observed, by the fixed precedence above. */
export const nextStep = (observed: Observed): Next => {
	const reconcile = toReconcile(observed)[0];
	if (reconcile)
		return step(
			"reconcile",
			`reconcile ${reconcile.target}: ${reconcile.reason}`,
			reconcile.target,
		);
	if (observed.isDetached)
		return step(
			"checkout",
			"HEAD is detached; check out the feature's branch",
			null,
		);
	const next =
		approvalStep(observed) ??
		handoffStep(observed.handoff) ??
		featureStep(observed) ??
		briefStep(observed.briefs);
	if (next) return next;
	if (observed.drafts > 0)
		return step("issue", `/odin:issue (${draftsWord(observed.drafts)})`, null);
	return finishedStep(observed.feature) ?? startStep(observed.elsewhere);
};
