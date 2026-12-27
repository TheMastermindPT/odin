// status-card.ts — the resume card of `odin status`: 6 to 12 short lines (13 with the
// guidance line, and at most 6 more for the developer's decisions), in this order (the
// bracketed ones only when they apply):
//   repo: <root>
//   branch: <branch> @ <sha> <subject>
//   worktree: clean | <n> changed, <m> untracked
//   feature: <slug> (<why it is current>[; <n> features name it]) | none | unavailable: <reason>
//   [intent: <approval> (<status>)]
//   [slices: <NN-id> <approval> (<status>)[, accepted @ <sha>
//     [ without proof of <what>: <why> (<n> proofs) | with <n> proofs not on record: <what>]
//     | awaiting acceptance | acceptance void: <why> | acceptance broken] · ...]
//   [other features: <slug>, ...]
//   [developer decisions: <n>[, the newest 5 here] (times in UTC), kept in <folders>
//     | none readable[; <k> unreadable (see diagnostics)]]
//   [  - <time> decided on | approved | accepted <files>[ (<why it holds no longer>)]
//     [ without proof of <what>][, noted "<text>"]; last answer: <header>: "<option>"
//     | typed answer] (up to 5: status-decisions-card.ts)
//   briefs: <kind/name> <state> · ...; <n> settled | none
//   last activity: <stage> at <time> on <branch> | none (<why>) | unavailable: <reason>
//   handoff: <pending step> | none | broken: <why>; session state: <...>
//   issue drafts: <n> pending | none | unavailable: <reason>
//   [guidance: <n> stale, <m> uncommitted[, <k> unknown] | fresh | unknown (<why>)]
//     — only when the repository has guidance files or their state cannot be read
//   next: <action>
// Missing data reads `unavailable: <reason>`, an empty answer `none`: never a bare 0.

import type { Unproven } from "../skills/_shared/acceptance.mjs";
import { unprovenText } from "./accepted-gaps.ts";
import { countStates, type GuidanceReport } from "./guidance-staleness.ts";
import type { Unavailable } from "./stats-log.ts";
import type {
	Activity,
	Handoff,
	IssueDrafts,
	SessionState,
} from "./status-activity.ts";
import {
	type Approval,
	ARTIFACTS,
	approvalState,
	type Briefs,
	type BriefView,
	type DocStatus,
	type FeatureView,
	type FileView,
	namesBranch,
	type SliceView,
} from "./status-artifacts.ts";
import type { GitFacts } from "./status-git.ts";
import type { Next } from "./status-next.ts";

export type CurrentBy = "branch" | "latest-change";

/** Every feature, the current one first and flagged, or unavailable. */
export type Features = readonly FeatureView[] | Unavailable;

export type CardInput = {
	readonly root: string;
	readonly git: GitFacts;
	readonly features: Features;
	readonly current_by: CurrentBy | null;
	readonly briefs: Briefs;
	readonly activity: Activity;
	readonly handoff: Handoff;
	readonly session_state: SessionState;
	readonly issue_drafts: IssueDrafts;
	readonly next: Next;
};

const APPROVAL_LABEL = {
	matches: "approved",
	"append-only": "approved (additions only)",
	reopens: "changed since approval",
	none: "not approved",
	unknown: "approval unclear",
	broken: "approval broken",
} as const satisfies Record<ReturnType<typeof approvalState>, string>;

/** Why `current` was picked on `branch`, in words. */
const pickedLabel = (
	current: FeatureView,
	picked: CurrentBy,
	branch: string,
): string => {
	if (picked === "latest-change") return "the most recently changed";
	return current.branch === branch
		? "its intent names this branch"
		: "one of its slices is built on this branch";
};

const gap = (u: Unavailable): string => `unavailable: ${u.reason}`;

const statusLabel = (status: DocStatus): string =>
	typeof status === "string" ? status : gap(status);

const approvalLabel = (approval: Approval): string =>
	APPROVAL_LABEL[approvalState(approval)];

const fileLabel = (view: FileView): string =>
	`${approvalLabel(view.approval)} (${statusLabel(view.status)})`;

/** What each accepted slice stands without, by its id (accepted-gaps.ts). */
type Gaps = ReadonlyMap<string, string>;

/** What the slice `id` stands without; its own record says it when `gaps` could not be
    read. */
const gapLabel = (
	id: string,
	unproven: Unproven | undefined,
	gaps: Gaps,
): string => {
	const own = unproven === undefined ? "" : unprovenText(unproven);
	const text = gaps.get(id) ?? own;
	return text === "" ? "" : ` ${text}`;
};

const acceptanceLabel = ({ id, acceptance }: SliceView, gaps: Gaps): string => {
	switch (acceptance?.state) {
		case undefined:
			return "";
		case "accepted":
			return `, accepted @ ${acceptance.commit.slice(0, 7)}${gapLabel(id, acceptance.unproven, gaps)}`;
		case "awaiting":
			return ", awaiting acceptance";
		case "void":
			return `, acceptance void: ${acceptance.reason}`;
		case "broken":
			return ", acceptance broken";
	}
};

const sliceName = (slice: SliceView): string =>
	(slice.file.split("/").at(-1) ?? slice.file).replace(/\.md$/, "");

const headLine = ({ branch, head }: GitFacts): string =>
	head.status === "ok"
		? `branch: ${branch} @ ${head.sha} ${head.subject}`
		: `branch: ${branch} @ ${gap(head)}`;

const worktreeLine = ({ changed, untracked }: GitFacts): string =>
	changed === 0 && untracked === 0
		? "worktree: clean"
		: `worktree: ${changed} changed, ${untracked} untracked`;

/** Why `current` was picked; with several features naming its branch, how many. */
const pickedWhy = (
	current: FeatureView,
	features: readonly FeatureView[],
	picked: CurrentBy | null,
	branch: string,
): string => {
	if (picked === null) return "";
	const tied =
		picked === "branch"
			? features.filter((f) => namesBranch(f, branch)).length
			: 1;
	const many = tied > 1 ? `; ${tied} features name it` : "";
	return ` (${pickedLabel(current, picked, branch)}${many})`;
};

const featureLines = (
	features: Features,
	picked: CurrentBy | null,
	branch: string,
	gaps: Gaps,
): string[] => {
	if ("status" in features) return [`feature: ${gap(features)}`];
	const current = features.find((f) => f.current);
	const others = features.filter((f) => !f.current);
	if (current === undefined) return ["feature: none"];
	const why = pickedWhy(current, features, picked, branch);
	const slices = current.slices.map(
		(s) => `${sliceName(s)} ${fileLabel(s)}${acceptanceLabel(s, gaps)}`,
	);
	return [
		`feature: ${current.slug}${why}`,
		`intent: ${current.intent ? fileLabel(current.intent) : "none"}`,
		`slices: ${slices.length > 0 ? slices.join(" · ") : "none"}`,
		...(others.length > 0
			? [`other features: ${others.map((f) => f.slug).join(", ")}`]
			: []),
	];
};

const briefLabel = (brief: BriefView): string => {
	const name = brief.file.startsWith(`${ARTIFACTS}/`)
		? brief.file.slice(ARTIFACTS.length + 1)
		: brief.file;
	const state = brief.approval
		? `${approvalLabel(brief.approval)} (${statusLabel(brief.status)})`
		: statusLabel(brief.status);
	return `${name} ${state}`;
};

const briefsLine = (briefs: Briefs): string => {
	if ("status" in briefs) return `briefs: ${gap(briefs)}`;
	const settled = briefs.settled > 0 ? `${briefs.settled} settled` : "";
	if (briefs.active.length === 0)
		return settled ? `briefs: none active; ${settled}` : "briefs: none";
	const active = briefs.active.map(briefLabel).join(" · ");
	return `briefs: ${active}${settled ? `; ${settled}` : ""}`;
};

const activityLine = (activity: Activity): string => {
	if (activity.status === "ok")
		return `last activity: ${activity.stage} at ${activity.time} on ${activity.branch}`;
	if (activity.status === "none")
		return `last activity: none (${activity.reason})`;
	return `last activity: ${gap(activity)}`;
};

const handoffText = (handoff: Handoff): string => {
	if (handoff.status === "none") return "none";
	if (handoff.status === "broken") return `broken: ${handoff.reason}`;
	const slice = handoff.slice ? ` (slice ${handoff.slice})` : "";
	const drift = handoff.drift ? ` (artifact ${handoff.drift})` : "";
	return `${handoff.next}${slice} from ${handoff.time ?? "an unknown time"}${drift}`;
};

const sessionText = (state: SessionState): string => {
	if (state.status === "none") return "none";
	if (state.status === "broken") return `broken: ${state.reason}`;
	return `compacted ${state.time}${state.commit ? ` at ${state.commit}` : ""}`;
};

const draftsLine = (drafts: IssueDrafts): string => {
	if (drafts.status === "ok") return `issue drafts: ${drafts.pending} pending`;
	if (drafts.status === "none") return "issue drafts: none";
	return `issue drafts: ${gap(drafts)}`;
};

/** True when the card shows a guidance line: there are guidance files, or their state
    cannot be read. */
export const showsGuidance = (report: GuidanceReport): boolean =>
	report.status === "unknown" || report.files.length > 0;

const guidanceLines = (report: GuidanceReport): string[] => {
	if (!showsGuidance(report)) return [];
	if (report.status === "unknown") return [`guidance: unknown (${report.why})`];
	const { stale, uncommitted, unknown } = countStates(report.files);
	if (stale + uncommitted + unknown === 0) return ["guidance: fresh"];
	const unread = unknown > 0 ? `, ${unknown} unknown` : "";
	return [`guidance: ${stale} stale, ${uncommitted} uncommitted${unread}`];
};

/** The card's lines for what status read, with the guidance line when `guidance` has
    something to show, the lines of the developer's `decisions` (status-decisions.ts) and
    what the accepted slices stand without (`gaps`). */
export const cardLines = (
	input: CardInput,
	guidance: GuidanceReport,
	decisions: readonly string[],
	gaps: Gaps,
): string[] => [
	`repo: ${input.root}`,
	headLine(input.git),
	worktreeLine(input.git),
	...featureLines(input.features, input.current_by, input.git.branch, gaps),
	...decisions,
	briefsLine(input.briefs),
	activityLine(input.activity),
	`handoff: ${handoffText(input.handoff)}; session state: ${sessionText(input.session_state)}`,
	draftsLine(input.issue_drafts),
	...guidanceLines(guidance),
	`next: ${input.next.reason}`,
];
