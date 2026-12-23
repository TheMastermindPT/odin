// status-home.ts — where `odin status` reads `.odin/` from (W3c S3). The main worktree
// reads its own. A linked worktree (its own git dir is not the common one) with no
// `.odin/artifacts` reads the main checkout: the main worktree `git worktree list` names
// first, unless that is a bare repository. A list git refuses keeps home at the worktree,
// with a diagnostic. An `.odin/` or `.odin/artifacts` that is a link stays the home (a
// link to a missing folder is read as broken by status-artifacts.ts, never as absent).
//
// With files in both places the work decides, not the folder: home is the place whose
// feature names the checked-out branch, then whose flat design does, then whose stage
// brief does; on a tie, the worktree. A review or a validation report never makes a home,
// and neither does part of a feature the main checkout holds more of. When neither place
// names the branch, a worktree whose `.odin/` is not gitignored keeps its own; a
// gitignored one is home only when it has a feature the main checkout has not, or the
// main checkout has none.
//
// Nothing is left out silently:
//   reports   read from both places when the main checkout is home: `odin next` matches a
//             review by its branch and commit, a validation by its parent;
//   broken    a file of the branch's feature that is in the worktree only, or differs
//             there: where to move it; and one feature name used for two features, since a
//             gitignored worktree shares its approvals with the main checkout by name;
//   notes     any other file of the place not read that could be about this work.
// Approvals and acceptances are only ever read for the files of the home. The session
// state is still the worktree's own (status-activity.ts).
//
// Importable: homeOf, Home.

import { lstatSync } from "node:fs";
import { join } from "node:path";
import { realPath } from "../skills/_shared/real-path.mjs";
import { listWorktrees } from "../skills/_shared/worktrees.mjs";
import { gitProblem } from "./git.ts";
import {
	type HomeDoc,
	hasFeature,
	type Place,
	readPlace,
} from "./home-files.ts";
import type { AbsPath, Slug } from "./packet-types.ts";
import type { Broken } from "./status-artifacts.ts";
import { type Repo, readGit } from "./status-git.ts";

export type Home = {
	/** The folder `.odin/` is read under. */
	readonly root: AbsPath;
	/** The folders reviews and validation reports are read under, home first. */
	readonly reports: readonly AbsPath[];
	/** Files in the wrong place that a person has to move. */
	readonly broken: readonly Broken[];
	/** What of the other place is not read, or could not be. */
	readonly notes: readonly string[];
	/** The notes, after the place read when it is not the worktree. */
	readonly diagnostics: readonly string[];
};

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** What is at `.odin/artifacts` in the worktree. */
const ownAt = (root: AbsPath): "none" | "link" | "folder" => {
	const paths = [join(root, ".odin"), join(root, ".odin", "artifacts")];
	const stats = paths.map((path) => lstatSync(path, { throwIfNoEntry: false }));
	if (stats.some((s) => s?.isSymbolicLink())) return "link";
	return stats[1] === undefined ? "none" : "folder";
};

const isLinked = (repo: Repo): boolean =>
	realPath(repo.gitDir) !== realPath(repo.commonDir);

const only = (root: AbsPath, notes: readonly string[] = []): Home => ({
	root,
	reports: [root],
	broken: [],
	notes,
	diagnostics: notes,
});

const fromMain = (main: AbsPath): string =>
	`.odin/ read from the main checkout ${main}`;

/** `file` of `place` as a message names it: absolute, with `/`. */
const pathIn = ({ root }: Place, file = ""): string =>
	join(root, file).replaceAll("\\", "/");

/** Kinds that report on work and never say what the work is. */
const REPORTS: ReadonlySet<string> = new Set([
	"reviews",
	"validation",
	"architecture-reviews",
]);

const isReport = ({ kind }: HomeDoc): boolean => REPORTS.has(kind);

const FEATURE_WEIGHT = 3;

/** What a flat document that names the branch weighs, in the order `odin next` picks its
    scope: a feature, a design, a stage brief. */
const FLAT_WEIGHTS: { readonly [kind: string]: number } = {
	designs: 2,
	discover: 1,
	research: 1,
	solutions: 1,
};

/** A linked worktree and the main checkout, when both may hold documents. */
type Both = {
	readonly own: Place;
	readonly main: Place;
	readonly branch: string;
	/** Whether git ignores the worktree's `.odin/artifacts`. */
	readonly isIgnored: boolean;
};

const docIn = (place: Place, file: string): HomeDoc | undefined =>
	place.docs.find((d) => d.file === file);

const isSame = (a: HomeDoc, b: HomeDoc | undefined): boolean =>
	a.text !== null && a.text === b?.text;

/** The intent and slice files of feature `slug` in `place`. */
const featureDocs = (place: Place, slug: Slug): HomeDoc[] =>
	place.docs.filter((d) => d.slug === slug);

const slugsOf = (place: Place): Slug[] => [
	...new Set(place.docs.flatMap((d) => d.slug ?? [])),
];

/** What the worktree's files of feature `slug` weigh: slices without an intent less than
    a feature, a part of what the main checkout holds nothing. Tracked files are the
    branch's own version, whatever the main checkout's has more. */
const ownFeatureWeight = (both: Both, slug: Slug): number => {
	const { own, main, isIgnored } = both;
	const there = featureDocs(main, slug);
	const hasIntent = hasFeature(own, slug);
	if (there.length === 0) return hasIntent ? FEATURE_WEIGHT : 2;
	const isWhole = isIgnored
		? there.every((d) => docIn(own, d.file) !== undefined)
		: hasIntent;
	return isWhole ? FEATURE_WEIGHT : 0;
};

/** How strongly `place` names the branch: 0 for not at all. */
const claimOf = (
	place: Place,
	branch: string,
	featureWeight: (slug: Slug) => number,
): number => {
	const weights = place.docs
		.filter((d) => d.branch === branch)
		.map((d) =>
			d.slug === null ? (FLAT_WEIGHTS[d.kind] ?? 0) : featureWeight(d.slug),
		);
	return Math.max(0, ...weights);
};

/** Whether the worktree is home when neither place names the branch. */
const isOwnUnnamed = ({ own, main, isIgnored }: Both): boolean => {
	if (!isIgnored) return true;
	if (slugsOf(own).some((slug) => featureDocs(main, slug).length === 0))
		return true;
	if (main.problem !== null || hasFeature(main)) return false;
	return own.docs.some((d) => !isReport(d));
};

const isOwnHome = (both: Both): boolean => {
	const { own, main, branch } = both;
	// Read there, so status tells why it cannot be listed.
	if (own.problem !== null) return true;
	const here = claimOf(own, branch, (slug) => ownFeatureWeight(both, slug));
	const there = claimOf(main, branch, () => FEATURE_WEIGHT);
	return here === 0 && there === 0 ? isOwnUnnamed(both) : here >= there;
};

/** Where the worktree's `doc`, of a feature read from the main checkout, has to go; null
    when both hold the same text. */
const strayOf = ({ own, main }: Both, doc: HomeDoc): Broken | null => {
	const there = docIn(main, doc.file);
	if (isSame(doc, there)) return null;
	const [from, to] = [pathIn(own, doc.file), pathIn(main, doc.file)];
	const reason =
		there === undefined
			? `it is in this worktree only, and its feature is in the main checkout: move ${from} to ${to}`
			: `the copy in this worktree is not the one in the main checkout, which is read: put the right text in ${to}, then move ${from} out of .odin/artifacts/`;
	return { target: doc.file, reason };
};

/** Why feature `slug`, in both places, may be two features; null when their intents name
    one branch, or one place has no intent. */
const twoFeatures = ({ own, main }: Both, slug: Slug): Broken | null => {
	const intentIn = (place: Place) =>
		featureDocs(place, slug).find((d) => d.isIntent);
	const [here, there] = [intentIn(own), intentIn(main)];
	if (here === undefined || there === undefined) return null;
	if (here.branch === there.branch) return null;
	return {
		target: here.file,
		reason: `this worktree and the main checkout each have a feature ${slug} (branch ${here.branch ?? "none"} and ${there.branch ?? "none"}), and approvals are kept by that name: rename the folder of one, ${pathIn(own, here.file)} or ${pathIn(main, there.file)}`,
	};
};

/** What a person has to move or rename. Only for a gitignored `.odin/`: tracked files are
    each branch's own version, and git brings them together. */
const brokenOf = (both: Both, isOwn: boolean): Broken[] => {
	const { own, main, branch, isIgnored } = both;
	if (!isIgnored) return [];
	return slugsOf(own).flatMap((slug) => {
		const [here, there] = [featureDocs(own, slug), featureDocs(main, slug)];
		const isNamed = [...here, ...there].some((d) => d.branch === branch);
		if (there.length === 0 || !isNamed) return [];
		const two = twoFeatures(both, slug);
		if (two !== null) return [two];
		return isOwn ? [] : here.flatMap((d) => strayOf(both, d) ?? []);
	});
};

/** The worktree's files that are not read while the main checkout is home. */
const unreadHere = ({ own, main, branch, isIgnored }: Both): HomeDoc[] =>
	own.docs.filter(
		(d) =>
			!isReport(d) &&
			(isIgnored || d.branch === branch) &&
			!isSame(d, docIn(main, d.file)),
	);

/** The main checkout's files about this branch that are not read while the worktree is
    home. A tracked file both have is each branch's own version. */
const unreadThere = ({ own, main, branch, isIgnored }: Both): HomeDoc[] =>
	main.docs.filter((d) => {
		const here = docIn(own, d.file);
		const isRead = isIgnored ? isSame(d, here) : here !== undefined;
		return d.branch === branch && !isRead;
	});

const SHOWN = 3;

/** The line for `docs` of `from` that are not read, or none. */
const unreadNote = (
	docs: readonly HomeDoc[],
	from: Place,
	to: Place,
): string[] => {
	if (docs.length === 0) return [];
	const names = docs.slice(0, SHOWN).map((d) => d.file);
	const more = docs.length - names.length;
	return [
		`not read, in ${pathIn(from)}: ${names.join(", ")}${more > 0 ? ` and ${more} more` : ""}; move what belongs to this work to the same path under ${pathIn(to)}`,
	];
};

const homeOfBoth = (both: Both, problems: readonly string[]): Home => {
	const { own, main } = both;
	const isOwn = isOwnHome(both);
	const broken = brokenOf(both, isOwn);
	const told = new Set(broken.map((b) => b.target));
	const untold = (docs: readonly HomeDoc[]) =>
		docs.filter((d) => !told.has(d.file));
	if (isOwn) {
		const unlisted =
			main.problem === null
				? []
				: [`cannot list ${pathIn(main)}/.odin/artifacts: ${main.problem}`];
		const notes = unreadNote(untold(unreadThere(both)), main, own);
		return { ...only(own.root, [...problems, ...unlisted, ...notes]), broken };
	}
	const notes = [
		...problems,
		...unreadNote(untold(unreadHere(both)), own, main),
	];
	const alsoRead = own.docs.some(isReport)
		? "; reviews and validations from this worktree too"
		: "";
	return {
		root: main.root,
		reports: [main.root, own.root],
		broken,
		notes,
		diagnostics: [`${fromMain(main.root)}${alsoRead}`, ...notes],
	};
};

/** Whether git ignores the documents of `root`; with why, when it cannot tell. */
const ignoredAt = (root: AbsPath) => {
	const probe = ".odin/artifacts/features/probe.md";
	const run = readGit(root, ["check-ignore", "-q", "--no-index", "--", probe]);
	const isTold = run.status === 0 || run.status === 1;
	return {
		isIgnored: run.status === 0,
		problems: isTold
			? []
			: [`cannot tell whether .odin/ is gitignored: ${gitProblem(run)}`],
	};
};

/** The main worktree of the repository, or null for a bare one; throws when git fails. */
const mainOf = (root: AbsPath): AbsPath | null => {
	const [first] = listWorktrees(root);
	return first && !first.bare ? realPath(first.path) : null;
};

/** The home of `repo`'s `.odin/` (see the header). */
export const homeOf = (repo: Repo): Home => {
	const own = ownAt(repo.root);
	if (own === "link" || !isLinked(repo)) return only(repo.root);
	let main: AbsPath | null;
	try {
		main = mainOf(repo.root);
	} catch (error) {
		return only(repo.root, [
			`.odin/ read from this worktree: ${messageOf(error)}`,
		]);
	}
	if (main === null || main === repo.root) return only(repo.root);
	if (own === "none") return { ...only(main), diagnostics: [fromMain(main)] };
	const { isIgnored, problems } = ignoredAt(repo.root);
	const both = {
		own: readPlace(repo.root),
		main: readPlace(main),
		branch: repo.facts.branch,
		isIgnored,
	};
	return homeOfBoth(both, problems);
};
