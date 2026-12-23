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
// what they are on. When several name the branch, a diagnostic lists them. One picked only
// as the most recently changed is shown for context: the next step is never its, nor that
// of a flat brief whose `branch:` is another one.
// `--all` has no such fallback (pickNamed): a row shows a feature only when its branch is
// named, there or in a slice's acceptance record.

import { join } from "node:path";
import { acceptancesOf } from "../skills/_shared/acceptance.mjs";
import { DETACHED } from "../skills/_shared/cycles.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { withAcceptances } from "./acceptance-state.ts";
import type { AbsPath } from "./packet-types.ts";
import { isPassedIn } from "./slice-passed.ts";
import type { Unavailable } from "./stats-log.ts";
import { readSide } from "./status-activity.ts";
import {
	type Artifacts,
	type BriefView,
	type Broken,
	brokenReports,
	type FeatureView,
	isFinished,
	namesBranch,
	readArtifacts,
	type SliceView,
} from "./status-artifacts.ts";
import type { CardInput, CurrentBy, Features } from "./status-card.ts";
import { type Repo, readRepo } from "./status-git.ts";
import { type Home, homeOf } from "./status-home.ts";
import {
	featureConflicts,
	type Next,
	nextStep,
	type Observed,
	toReconcile,
} from "./status-next.ts";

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
	/** With no current feature: why one that may name the branch cannot be read. */
	readonly untold?: readonly string[];
};

const NONE_PICKED = { current: null, currentBy: null, onBranch: [] } as const;

/** Why the current feature is one of several naming `branch`, or none for one. */
const tieDiagnostics = (picked: Picked, branch: string): string[] => {
	const [shown, ...rest] = picked.onBranch;
	if (shown === undefined || rest.length === 0) return [];
	const slugs = picked.onBranch.map((f) => f.slug).join(", ");
	// `--all` puts a feature in progress before a finished one (pickNamed).
	const isLatest = rest.every((f) => latestFirst(shown, f) <= 0);
	const why = isLatest ? "" : " one in progress";
	return [
		`${picked.onBranch.length} features name branch ${branch} (${slugs}): showing ${shown.slug}, the most recently changed${why}`,
	];
};

/** Every feature, the current one (by the rule above) first and flagged, the others
    latest changed first. `odin evidence` picks its feature by the same rule. */
export const pickFeature = (
	all: readonly FeatureView[] | Unavailable,
	branch: string,
	names: (feature: FeatureView) => boolean = (f) => namesBranch(f, branch),
): Picked => {
	if ("status" in all) return { features: all, ...NONE_PICKED };
	const sorted = [...all].sort(latestFirst);
	const onBranch = sorted.filter(names);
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

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** `text` with every path into an `.odin/` or `.git/` folder told from that folder. */
export const relative = (text: string): string =>
	text.replace(
		/(?<![^\s'"(`])(?:[A-Za-z]:)?[\\/](?:(?!, )[^:*?"<>|\n])*?(?=\.(?:odin|git)[\\/])/g,
		"",
	);

/** Why `feature` may name a branch nobody can read: its folder or one of its files. */
const unreadable = (feature: FeatureView, broken: readonly Broken[]) => {
	const { path, intent, slices } = feature;
	const files = [...(intent ? [intent] : []), ...slices]
		.filter((view) => view.approval.startsWith("broken: cannot read"))
		.map((view) => view.file);
	const targets = new Set([path, `${path}/slices`, ...files]);
	return broken
		.filter(({ target }) => targets.has(target))
		.map(({ target, reason }) => `${target}: ${relative(reason)}`);
};

type PickPlace = {
	readonly home: AbsPath;
	readonly broken: readonly Broken[];
};

/** The feature that names `branch`, also by the acceptance record of a slice, one in
    progress before a finished one, else none:
    with why, when something that may name it cannot be read. */
export const pickNamed = (
	all: readonly FeatureView[] | Unavailable,
	branch: string,
	{ home, broken }: PickPlace,
): Picked => {
	if ("status" in all)
		return { features: all, ...NONE_PICKED, untold: [all.reason] };
	if (branch === DETACHED) return { features: all, ...NONE_PICKED };
	const untold = all.flatMap((feature) => unreadable(feature, broken));
	const isRecorded = (file: string): boolean => {
		try {
			return acceptancesOf(join(home, file)).latest?.build_branch === branch;
		} catch (error) {
			untold.push(`acceptance of ${file}: ${relative(messageOf(error))}`);
			return false;
		}
	};
	const picked = pickFeature(
		all,
		branch,
		(f) => namesBranch(f, branch) || f.slices.some((s) => isRecorded(s.file)),
	);
	if (picked.currentBy !== "branch")
		return { features: all, ...NONE_PICKED, untold };
	const onBranch = [
		...picked.onBranch.filter((f) => !isFinished(f)),
		...picked.onBranch.filter(isFinished),
	];
	return { ...picked, current: onBranch[0] ?? null, onBranch };
};

type Pick = (
	all: readonly FeatureView[] | Unavailable,
	branch: string,
	place: PickPlace,
) => Picked;

const pickLatest: Pick = (all, branch) => pickFeature(all, branch);

/** Whether the lane goes on past a slice of `feature` that waits for its acceptance
    (slice-passed.ts). */
const passedIn =
	({ root }: Repo, home: AbsPath, feature: FeatureView | null) =>
	({ acceptance, file }: SliceView): boolean =>
		feature?.intent != null &&
		acceptance?.state === "awaiting" &&
		isPassedIn({
			root,
			feature: feature.slug,
			intent: join(home, feature.intent.file),
			file: join(home, file),
		});

/** The reviews and validation reports nobody can read, one of the worktree told by its
    full path while the main checkout is home. */
const badReportsOf = ({ root, reports }: Home): Broken[] =>
	reports.flatMap((at) =>
		brokenReports(at).map(({ target, reason }) => ({
			target: at === root ? target : join(at, target).replaceAll("\\", "/"),
			reason,
		})),
	);

/** The active flat briefs whose step is this branch's: all but those naming another one,
    with why nothing is in progress when only such a one is left. */
const briefsOf = (
	{ briefs, briefBranches }: Artifacts,
	branch: string,
): { mine: readonly BriefView[]; elsewhere?: string } => {
	if ("status" in briefs) return { mine: [] };
	const named = ({ file }: BriefView) => briefBranches.get(file) ?? branch;
	const mine = briefs.active.filter((brief) => named(brief) === branch);
	const other = briefs.active.find((brief) => named(brief) !== branch);
	return other === undefined
		? { mine }
		: {
				mine,
				elsewhere: `nothing in progress on this branch (${other.file} names ${named(other)})`,
			};
};

/** The next step of the feature that holds the slice file `file`, whatever branch the
    checkout at `cwd` is on (`odin accept` from the main checkout); a flat brief is no
    part of it. */
export const nextOfFeature = (cwd: string, file: AbsPath): Next => {
	const real = realPosix(file);
	const { observed } = readStatus(cwd, (all, branch, { home }) =>
		pickFeature(all, branch, ({ path }) =>
			real.startsWith(`${realPosix(join(home, path))}/`),
		),
	);
	return nextStep({ ...observed, briefs: [], isDetached: false });
};

/** What status reads for the worktree at `cwd`: the card's parts, the repo, the home
    of its `.odin/`, the pick (by `pick`), what the next step came from, what is left to
    reconcile and the diagnostics. Throws outside a repository. */
export const readStatus = (cwd: string, pick: Pick = pickLatest) => {
	const repo = readRepo(cwd);
	const home = homeOf(repo);
	const artifacts = withAcceptances(readArtifacts(home.root), repo, home.root);
	const side = readSide(repo, home.root);
	const picked = pick(artifacts.features, repo.facts.branch, {
		home: home.root,
		broken: artifacts.broken,
	});
	const badReports = badReportsOf(home);
	const told = new Set(artifacts.broken.map((b) => b.target));
	// A feature shown only as the latest changed is another branch's: its step is not ours.
	const other = picked.currentBy === "latest-change" ? picked.current : null;
	const { mine, elsewhere } = briefsOf(artifacts, repo.facts.branch);
	const why =
		other === null
			? elsewhere
			: `no feature names this branch (${other.slug} is only the most recently changed)`;
	const observed: Observed = {
		branch: repo.facts.branch,
		isDetached: repo.facts.branch === DETACHED,
		broken: [
			...artifacts.broken,
			...badReports.filter((b) => !told.has(b.target)),
			...side.broken,
		],
		feature: other === null ? picked.current : null,
		isPassed: passedIn(repo, home.root, picked.current),
		...(why === undefined ? {} : { elsewhere: why }),
		briefs: mine,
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
		...[...reconcile, ...featureConflicts(other)].map(
			(b) => `${b.target}: ${b.reason}`,
		),
		...tieDiagnostics(picked, repo.facts.branch),
		...(picked.untold ?? []).map((why) => `cannot tell its feature: ${why}`),
		...side.diagnostics,
		...home.diagnostics,
	];
	return {
		repo,
		home: home.root,
		/** The folders reviews and validation reports are read under. */
		reports: home.reports,
		badReports,
		picked,
		observed,
		/** The `branch:` of each flat brief that names one, by its file. */
		briefBranches: artifacts.briefBranches,
		parts,
		reconcile,
		diagnostics,
	};
};

export type StatusRead = ReturnType<typeof readStatus>;
