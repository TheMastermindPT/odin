// status-read.ts — the pipeline every `odin status` mode runs for one worktree: the git
// facts (status-git.ts), the home of its `.odin/` (status-home.ts), the features and
// briefs read there (status-artifacts.ts), whether the developer accepted each built
// slice (acceptance-state.ts), the activity, handoff, session state and
// issue drafts (status-activity.ts), the current feature and the next step
// (status-next.ts). Plain status prints its card; `--all` runs it per worktree
// (status-fleet.ts), `--brief` reads its parts (status-brief.ts) and `--resolve`
// names the one feature on the branch from its pick (status-resolve.ts).
//
// The current feature is the one that names the checked-out branch: in the `branch:` field
// of its `intent.md`, or in the `build_branch:` of a slice file (a slice built on a branch
// of its own); with several, or with none naming it, the one whose files changed
// most recently (then by name). Whether a slice is finished is not recorded in any file,
// so "slices not all done" cannot pick it; the branch is the developer's own statement of
// what they are on. When several name the branch, a diagnostic lists them.

import { withAcceptances } from "./acceptance-state.ts";
import type { Unavailable } from "./stats-log.ts";
import { readSide } from "./status-activity.ts";
import {
	type FeatureView,
	namesBranch,
	readArtifacts,
} from "./status-artifacts.ts";
import type { CardInput, CurrentBy, Features } from "./status-card.ts";
import { readRepo } from "./status-git.ts";
import { homeOf } from "./status-home.ts";
import { nextStep, toReconcile } from "./status-next.ts";

const changedAt = (feature: FeatureView): number =>
	feature.last_changed === null
		? Number.NEGATIVE_INFINITY
		: Date.parse(feature.last_changed);

const latestFirst = (a: FeatureView, b: FeatureView): number =>
	changedAt(b) - changedAt(a) || a.slug.localeCompare(b.slug);

type Picked = {
	readonly features: Features;
	readonly current: FeatureView | null;
	readonly currentBy: CurrentBy | null;
	/** Every feature naming the branch, latest changed first (empty when none). */
	readonly onBranch: readonly FeatureView[];
};

const NONE_PICKED = { current: null, currentBy: null, onBranch: [] } as const;

/** Why the current feature is one of several naming `branch`, or none for one. */
const tieDiagnostics = (picked: Picked, branch: string): string[] => {
	const [shown, ...rest] = picked.onBranch;
	if (shown === undefined || rest.length === 0) return [];
	const slugs = picked.onBranch.map((f) => f.slug).join(", ");
	return [
		`${picked.onBranch.length} features name branch ${branch} (${slugs}): showing ${shown.slug}, the most recently changed`,
	];
};

/** Every feature, the current one (by the rule above) first and flagged, the others
    latest changed first. `odin evidence` picks its feature by the same rule. */
export const pickFeature = (
	all: readonly FeatureView[] | Unavailable,
	branch: string,
): Picked => {
	if ("status" in all) return { features: all, ...NONE_PICKED };
	const sorted = [...all].sort(latestFirst);
	const onBranch = sorted.filter((feature) => namesBranch(feature, branch));
	const picked = onBranch[0] ?? sorted[0];
	if (picked === undefined) return { features: [], ...NONE_PICKED };
	const current = { ...picked, current: true };
	return {
		features: [current, ...sorted.filter((feature) => feature !== picked)],
		current,
		currentBy: onBranch.length > 0 ? "branch" : "latest-change",
		onBranch,
	};
};

/** What status reads for the worktree at `cwd`: the card's parts, the repo, the home
    of its `.odin/`, the pick, what is left to reconcile and the diagnostics. Throws
    outside a repository. */
export const readStatus = (cwd: string) => {
	const repo = readRepo(cwd);
	const home = homeOf(repo);
	const artifacts = withAcceptances(readArtifacts(home.root), repo, home.root);
	const side = readSide(repo, home.root);
	const picked = pickFeature(artifacts.features, repo.facts.branch);
	const observed = {
		branch: repo.facts.branch,
		broken: [...artifacts.broken, ...side.broken],
		feature: picked.current,
		briefs: "status" in artifacts.briefs ? [] : artifacts.briefs.active,
		handoff: side.handoff,
		drafts: side.issue_drafts.status === "ok" ? side.issue_drafts.pending : 0,
	};
	const next = nextStep(observed);
	const reconcile = toReconcile(observed);
	const parts: CardInput = {
		root: repo.root,
		git: repo.facts,
		features: picked.features,
		current_by: picked.currentBy,
		briefs: artifacts.briefs,
		activity: side.activity,
		handoff: side.handoff,
		session_state: side.session_state,
		issue_drafts: side.issue_drafts,
		next,
	};
	const diagnostics = [
		...reconcile.map((b) => `${b.target}: ${b.reason}`),
		...tieDiagnostics(picked, repo.facts.branch),
		...side.diagnostics,
		...home.diagnostics,
	];
	return { repo, home: home.root, picked, parts, reconcile, diagnostics };
};

export type StatusRead = ReturnType<typeof readStatus>;
