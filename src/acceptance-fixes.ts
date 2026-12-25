// acceptance-fixes.ts: which slices of a feature a deep-review fix commit reaches, for
// acceptance-state.ts. A fix commit carries a `Review:` trailer (commit-marks.mjs). It
// reaches
//   - every slice whose write-set allows a path it changed (packet-writeset.ts, the
//     feature's own `.odin/` files aside);
//   - a slice whose write-set or Test Contract cannot be read, or whose write-set lists no
//     file: it may have changed that slice, and nothing here can tell;
//   - when no slice's write-set allows a changed path, the slice that owns the round: the
//     file whose `Test Contract: fix<N>` names the commit's review (`Review: <path>` on a
//     line of its own, as implement writes it). When none names it the round cannot be
//     told, and the last fix contract counts, or with none the last slice file, where the
//     workflow puts them; the reason says so.
// A guide (AGENTS.md, CLAUDE.md, `.odin/guidance/`) never counts as a changed path: every
// slice may list one. Other text (Markdown, .txt, .rst, .adoc, a file under `.odin/`)
// counts only where a write-set names it, since it may be the product itself, or cannot be
// told; so does text that a program reads (READ_TEXT), always. A fix commit that changed
// nothing that counts reaches only the slice that owns its round, and that one only when
// the contract of the round names a test: its proof is still owed. One that changed more
// always reaches some slice: it is never dropped in silence, and neither
// is a write-set entry that was not read as a file (`note`). Only the commits made on a
// tip's own line count, not what a merge brought in.
//
// On a build branch of the feature every fix commit is the feature's. On HEAD (its
// branches are gone) another feature's may stand too, so one counts only when it is known
// to be this feature's: a fix contract of the feature names its review, or the review file
// says (`branch:`) that it reviewed a branch of the feature. One whose review says another
// branch is another feature's; one that tells neither is a note, never a void.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type RangeCommit, reviewOf } from "../skills/_shared/commit-marks.mjs";
import {
	contractSections,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { type History, kept, once } from "./acceptance-history.ts";
import type { AbsPath, RepoPath, Rev, Slug } from "./packet-types.ts";
import {
	allows,
	changedFiles,
	contractOf,
	declaredWriteSet,
	isFeatureOwn,
	normativeOf,
	trackedAt,
} from "./packet-writeset.ts";
import { leftOutNote } from "./packet-writeset-text.ts";
import { reviewAt } from "./status-home.ts";

type FixCommit = {
	readonly sha: Rev;
	readonly short: string;
	readonly review: string;
	/** What it changed but guides, the feature's own `.odin/` files, and text that no
	    write-set names. */
	readonly paths: readonly RepoPath[];
	/** True when that leaves nothing of what it changed. */
	readonly isOnlyText: boolean;
};

/** A guide of a folder: inline, or the shadow one that Odin keeps (guidance-staleness.ts). */
const GUIDE = /(?:^|\/)(?:AGENTS|CLAUDE)\.md$|^\.odin\/guidance\//i;
const TEXT = /\.(?:md|markdown|txt|rst|adoc)$/i;
/** Text that a program reads: by its name, or in a folder whose files a test may read. */
const READ_TEXT =
	/(?:^|\/)(?:(?:requirements|constraints)(?:[^/]*|\/.*)\.txt|CMakeLists\.txt)$|(?:^|\/)(?:tests?|specs?|__tests__|__fixtures__|__snapshots__|fixtures?|testdata|evals?)\//i;

/** True for a text file that is part of a program only where a write-set names it. */
const isText = (path: RepoPath): boolean =>
	path.startsWith(".odin/") || (TEXT.test(path) && !READ_TEXT.test(path));

/** What one slice file says about fixes. */
type SliceScope = {
	readonly file: RepoPath;
	readonly writeSet: readonly RepoPath[];
	/** Every test file its contracts name; the write-set leaves the pinned ones out. */
	readonly testFiles: readonly RepoPath[];
	/** Why the write-set cannot be trusted to leave a path out, or null. */
	readonly unsure: string | null;
	/** What the write-set names that was not read as a file, or "". */
	readonly leftOut: string;
	/** The fix rounds it holds contracts for, with the review each one names. */
	readonly rounds: readonly {
		readonly round: number;
		readonly review: string | undefined;
		/** Whether its contract names a test. */
		readonly isTested: boolean;
	}[];
};

/** The tips that hold an accepted commit: build branches of the feature, or HEAD. */
export type Held = {
	readonly tips: readonly Rev[];
	readonly on: "build" | "head";
};

const FIX_ID = /^fix(\d+)$/;
const REVIEW_LINE = /^\s*Review:\s*`?([^\s`]+)`?\s*$/;

/** What the fix commits of one feature are judged with. */
export type FixContext = {
	readonly history: History;
	/** The folder the slice files are read under. */
	readonly home: AbsPath;
	/** The folders the reviews are read under (status-home.ts). */
	readonly reports: readonly AbsPath[];
	readonly feature: Slug;
	/** The feature's slice files, in order. */
	readonly files: readonly RepoPath[];
	/** The names of the feature's branches. */
	readonly branches: () => readonly string[];
};

/** What the fix commits after an acceptance do to it: why the first that reaches the slice
    does and the newest one that does, or what to say about its write-set when none does.
    Empty with nothing to say. */
export type FixVerdict = {
	readonly reached?: { readonly why: string; readonly by: Rev };
	readonly note?: string;
};

/** The fix commits to judge, oldest first, and what to say about another. */
type Fixes = { readonly fixes: readonly FixCommit[]; readonly note?: string };

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The write-set of the slice text `text` and what is wrong with it. */
const writeSetOf = (
	text: string,
	isTracked: ReturnType<typeof trackedAt>,
): Pick<SliceScope, "writeSet" | "testFiles" | "unsure" | "leftOut"> => {
	// A fix round's contract sits in Developer Context, which normativeOf leaves out.
	const normative = normativeOf(text);
	const contracts = contractSections(normative).map(({ id }) =>
		contractOf(normative, id),
	);
	const behaviors = contracts.flatMap((contract) => contract.behaviors);
	const read = declaredWriteSet(normative, behaviors, isTracked);
	const problem = contracts.find((c) => c.problem !== undefined)?.problem;
	const noFile = read.listsFiles ? null : "its write-set lists no file";
	return {
		writeSet: read.paths,
		testFiles: behaviors.flatMap(({ tests }) => tests.map(({ path }) => path)),
		leftOut: leftOutNote(read),
		unsure: problem ? `its Test Contract cannot be read (${problem})` : noFile,
	};
};

/** The fix rounds the slice text `text` holds contracts for: each one's contract id, its
    number and the review it names. */
export const fixRoundsIn = (text: string) =>
	contractSections(text).flatMap(({ id, body }) => {
		const round = FIX_ID.exec(id);
		if (!round) return [];
		const review = body
			.map(({ line }) => REVIEW_LINE.exec(line)?.[1])
			.find((path) => path !== undefined);
		return [{ id, round: Number(round[1]), review }];
	});

const scopeOf = (
	home: AbsPath,
	file: RepoPath,
	isTracked: ReturnType<typeof trackedAt>,
): SliceScope => {
	try {
		const text = readFileSync(join(home, file), "utf-8");
		const rounds = fixRoundsIn(text).map((round) => ({
			...round,
			isTested: parseTestContract(text, round.id).behaviors.some(
				({ tests }) => tests.length > 0,
			),
		}));
		return { file, rounds, ...writeSetOf(text, isTracked) };
	} catch (error) {
		const unsure = `its write-set cannot be read (${messageOf(error)})`;
		const none = { writeSet: [], testFiles: [], leftOut: "", rounds: [] };
		return { file, ...none, unsure };
	}
};

const isNamedIn = (scope: SliceScope, path: RepoPath): boolean =>
	scope.writeSet.some((entry) => allows(entry, path));

const touchedBy = (fix: FixCommit, scope: SliceScope): RepoPath | undefined =>
	fix.paths.find((path) => isNamedIn(scope, path));

/** The scopes of the slice `files`; throws when git cannot be read. */
const scopesOf = (
	root: AbsPath,
	home: AbsPath,
	files: readonly RepoPath[],
): SliceScope[] => {
	const notes: string[] = [];
	const isTracked = trackedAt(root, [null], notes);
	const read = files.map((file) => scopeOf(home, file, isTracked));
	const [problem] = notes;
	if (problem !== undefined) throw new Error(problem);
	return read;
};

/** What the write-set of one slice file says. */
export type WriteSet = {
	/** The files of the slice that a commit changes: those the write-set names, guides
	    aside, and every test file a contract names, or, when nothing tells the write-set,
	    all but Odin's own. */
	readonly touchedBy: (sha: Rev) => readonly RepoPath[];
	/** True when the write-set can be read and names `path`. */
	readonly names: (path: RepoPath) => boolean;
};

/** The write-set of the slice `file`. */
export const writeSetAt = (
	root: AbsPath,
	home: AbsPath,
	file: RepoPath,
): WriteSet => {
	const [scope] = scopesOf(root, home, [file]);
	const names = (path: RepoPath): boolean =>
		scope !== undefined && scope.unsure === null && isNamedIn(scope, path);
	const isOwn = (path: RepoPath): boolean =>
		scope === undefined || scope.unsure !== null
			? !path.startsWith(".odin/")
			: names(path) || scope.testFiles.some((test) => allows(test, path));
	return {
		names,
		touchedBy: (sha) =>
			changedFiles(root, `${sha}^`, sha)
				.map(({ path }) => path)
				.filter((path) => !GUIDE.test(path) && isOwn(path)),
	};
};

/** A reader of one feature's fix commits. Each call throws when git cannot be read, or a
    `Review:` trailer is no review path. */
export const fixReader = (context: FixContext) => {
	const { history, home, feature, files } = context;
	const { root } = history;
	const scopes = once(() => scopesOf(root, home, files));
	const paths = new Map<Rev, readonly RepoPath[]>();
	const pathsOf = (sha: Rev) =>
		kept(paths, sha, () =>
			changedFiles(root, `${sha}^`, sha).map(({ path }) => path),
		);

	/** Whether a change of `path` counts (see the header). */
	const isCounted = (path: RepoPath): boolean => {
		if (GUIDE.test(path) || isFeatureOwn(feature, path)) return false;
		return (
			!isText(path) ||
			scopes().some((s) => s.unsure !== null || isNamedIn(s, path))
		);
	};

	const rounds = once(() =>
		scopes()
			.flatMap((scope) =>
				scope.rounds.map((round) => ({ file: scope.file, ...round })),
			)
			.sort((a, b) => a.round - b.round),
	);

	/** The branch the review file `review` says it reviewed, or null when it tells none. */
	const reviewedBranch = (review: string): string | null => {
		const branch = reviewAt(context.reports, review)?.branch;
		return !branch || branch === "no-branch" ? null : branch;
	};

	/** Whether a commit on HEAD that names `review` is a fix of this feature; null when
	    nothing tells. */
	const isOurs = (review: string): boolean | null => {
		if (rounds().some((r) => r.review === review)) return true;
		const branch = reviewedBranch(review);
		return branch === null ? null : context.branches().includes(branch);
	};

	const fixOf = ({ sha, short }: RangeCommit, review: string): FixCommit => {
		const all = pathsOf(sha);
		const paths = all.filter(isCounted);
		const isOnlyText = all.length > 0 && paths.length === 0;
		return { sha, short, review, paths, isOnlyText };
	};

	/** The fix commits among `commits`, all made on a build branch of the feature. */
	const onBuildBranch = (commits: readonly RangeCommit[]): Fixes => ({
		fixes: commits.flatMap((c) => {
			const review = reviewOf(c);
			return review === null ? [] : [fixOf(c, review)];
		}),
	});

	/** The fix commits of this feature among `commits` of HEAD, and a note on the first
	    that does not tell whose it is (a trailer that is no review path tells nothing). */
	const onHead = (commits: readonly RangeCommit[]): Fixes => {
		const marked = commits.flatMap((c) => {
			const [review] = c.reviews;
			return review === undefined ? [] : [{ c, review, ours: isOurs(review) }];
		});
		const untold = marked.find(({ ours }) => ours === null);
		const fixes = marked
			.filter(({ ours }) => ours === true)
			.map(({ c, review }) => fixOf(c, review));
		return untold === undefined
			? { fixes }
			: {
					fixes,
					note: `fix commit ${untold.c.short} came after it was accepted, and its review ${untold.review} does not tell which feature it fixed`,
				};
	};

	/** The slice file that owns the round `fix` ended, and how that is known. */
	const ownerOf = ({ review }: FixCommit) => {
		const named = rounds().findLast((r) => r.review === review);
		if (named !== undefined)
			return {
				file: named.file,
				why: `, and this slice owns that fix round (fix${named.round})`,
			};
		const last = rounds().at(-1);
		const loose = ", in no slice's write-set; ";
		return last === undefined
			? {
					file: files.at(-1),
					why: `${loose}no slice has a fix contract, so the last slice counts as its owner`,
				}
			: {
					file: last.file,
					why: `${loose}no fix contract names its review, so the last one (fix${last.round}) counts as its round`,
				};
	};

	/** Why a fix that changed only text reaches the slice of `scope`, or null: it owns the
	    round, whose contract names a test. */
	const reachedByWords = (fix: FixCommit, scope: SliceScope): string | null => {
		const round = rounds().findLast((r) => r.review === fix.review);
		return round?.isTested && round.file === scope.file
			? `fix commit ${fix.short} came after it was accepted, and the contract of its round in this slice (fix${round.round}) names a test`
			: null;
	};

	/** Why `fix` reaches the slice of `scope`, or null. */
	const reachedBy = (fix: FixCommit, scope: SliceScope): string | null => {
		if (fix.isOnlyText) return reachedByWords(fix, scope);
		const path = touchedBy(fix, scope);
		if (path !== undefined)
			return `fix commit ${fix.short} changed ${path} after it was accepted`;
		if (scope.unsure !== null)
			return `fix commit ${fix.short} came after it was accepted and may have changed it: ${scope.unsure}`;
		const isLoose = scopes().every((s) => touchedBy(fix, s) === undefined);
		const owner = ownerOf(fix);
		return isLoose && owner.file === scope.file
			? `fix commit ${fix.short} came after it was accepted${owner.why}`
			: null;
	};

	/** What the fix commits after `commit` on the line of `tip` do to the slice `file`. */
	const verdictAt = (
		file: RepoPath,
		commit: Rev,
		tip: Rev,
		on: Held["on"],
	): FixVerdict => {
		const marked = history.after(tip, commit).filter((c) => c.reviews.length);
		if (marked.length === 0) return {};
		const { fixes, note } = (on === "build" ? onBuildBranch : onHead)(marked);
		const scope = scopes().find((s) => s.file === file);
		const last = fixes.at(-1);
		if (scope === undefined || last === undefined) return note ? { note } : {};
		const reaching = fixes.flatMap((fix) => {
			const why = reachedBy(fix, scope);
			return why === null ? [] : [{ why, by: fix.sha }];
		});
		const [first] = reaching;
		const newest = reaching.at(-1);
		if (first !== undefined && newest !== undefined)
			return { reached: { why: first.why, by: newest.by } };
		const leftOut = scope.leftOut
			? `fix commit ${last.short} touched no file of its write-set; ${scope.leftOut}`
			: undefined;
		const said = note ?? leftOut;
		return said ? { note: said } : {};
	};

	return (file: RepoPath, commit: Rev, { tips, on }: Held): FixVerdict => {
		const verdicts = tips.map((tip) => verdictAt(file, commit, tip, on));
		return (
			verdicts.find((v) => v.reached !== undefined) ??
			verdicts.find((v) => v.note !== undefined) ??
			{}
		);
	};
};
