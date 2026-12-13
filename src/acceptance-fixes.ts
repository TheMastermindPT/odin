// acceptance-fixes.ts: which slices of a feature a deep-review fix commit reaches, for
// acceptance-state.ts. A fix commit carries a `Review:` trailer (commit-marks.mjs). It
// reaches
//   - every slice whose write-set allows a path it changed (packet-writeset.ts, the
//     feature's own `.odin/` files aside);
//   - a slice whose write-set or Test Contract cannot be read, or whose write-set lists no
//     file: it may have changed that slice, and nothing here can tell;
//   - when no slice's write-set allows a changed path, the slice that owns the round: the
//     file holding its `Test Contract: fix<N>`. A commit does not say its N, so the
//     feature's fix commits, oldest first from its first accepted commit, are paired with
//     its fix contracts in number order (a commit past the last contract goes to the last
//     one). With no fix contract at all it is the last slice file, where the workflow puts
//     them.
// So a fix commit always reaches some slice: it is never dropped in silence, and neither
// is a write-set entry that was not read as a file (`note`). The caller names the branch
// tips to read; only the commits made on them count, not what a merge brought in.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { reviewOf } from "../skills/_shared/commit-marks.mjs";
import { contractSections } from "../skills/_shared/test-contract.mjs";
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

type FixCommit = {
	readonly sha: string;
	readonly short: string;
	readonly paths: readonly RepoPath[];
};

/** What one slice file says about fixes. */
type SliceScope = {
	readonly file: RepoPath;
	readonly writeSet: readonly RepoPath[];
	/** Why the write-set cannot be trusted to leave a path out, or null. */
	readonly unsure: string | null;
	/** What the write-set names that was not read as a file, or "". */
	readonly leftOut: string;
	/** The numbers of the fix rounds it holds contracts for. */
	readonly rounds: readonly number[];
};

const FIX_ID = /^fix(\d+)$/;

/** What the fix commits of one feature are judged with. */
export type FixContext = {
	readonly history: History;
	/** The folder the slice files are read under. */
	readonly home: AbsPath;
	readonly feature: Slug;
	/** The feature's slice files, in order. */
	readonly files: readonly RepoPath[];
	/** Every commit an acceptance record of the feature names. */
	readonly accepted: readonly Rev[];
};

/** What the fix commits after an acceptance do to it: why one reaches the slice, or what
    to say about its write-set when none does. Empty with nothing to say. */
export type FixVerdict = { readonly reached?: string; readonly note?: string };

const messageOf = (error: unknown): string =>
	error instanceof Error ? error.message : String(error);

/** The write-set of the slice text `text` and what is wrong with it. */
const writeSetOf = (
	text: string,
	isTracked: ReturnType<typeof trackedAt>,
): Pick<SliceScope, "writeSet" | "unsure" | "leftOut"> => {
	// A fix round's contract sits in Developer Context, which normativeOf leaves out.
	const normative = normativeOf(text);
	const contracts = contractSections(normative).map(({ id }) =>
		contractOf(normative, id),
	);
	const read = declaredWriteSet(
		normative,
		contracts.flatMap(({ behaviors }) => behaviors),
		isTracked,
	);
	const problem = contracts.find((c) => c.problem !== undefined)?.problem;
	const noFile = read.listsFiles ? null : "its write-set lists no file";
	return {
		writeSet: read.paths,
		leftOut: leftOutNote(read),
		unsure: problem ? `its Test Contract cannot be read (${problem})` : noFile,
	};
};

const scopeOf = (
	home: AbsPath,
	file: RepoPath,
	isTracked: ReturnType<typeof trackedAt>,
): SliceScope => {
	try {
		const text = readFileSync(join(home, file), "utf-8");
		const rounds = contractSections(text).flatMap(({ id }) => {
			const round = FIX_ID.exec(id);
			return round ? [Number(round[1])] : [];
		});
		return { file, rounds, ...writeSetOf(text, isTracked) };
	} catch (error) {
		const unsure = `its write-set cannot be read (${messageOf(error)})`;
		return { file, writeSet: [], leftOut: "", rounds: [], unsure };
	}
};

const touchedBy = (fix: FixCommit, scope: SliceScope): RepoPath | undefined =>
	fix.paths.find((path) => scope.writeSet.some((e) => allows(e, path)));

/** A reader of one feature's fix commits. Each call throws when git cannot be read, or a
    `Review:` trailer is no review path. */
export const fixReader = (context: FixContext) => {
	const { history, home, feature, files } = context;
	const { root } = history;
	const scopes = once(() => {
		const notes: string[] = [];
		const isTracked = trackedAt(root, [null], notes);
		const read = files.map((file) => scopeOf(home, file, isTracked));
		const [problem] = notes;
		if (problem !== undefined) throw new Error(problem);
		return read;
	});
	const paths = new Map<Rev, readonly RepoPath[]>();
	const pathsOf = (sha: Rev) =>
		kept(paths, sha, () =>
			changedFiles(root, `${sha}^`, sha)
				.map((f) => f.path)
				.filter((path) => !isFeatureOwn(feature, path)),
		);

	/** The fix commits after `commit` on the line of `tip`, oldest first. */
	const fixesAfter = (commit: Rev, tip: Rev): readonly FixCommit[] =>
		history
			.after(tip, commit)
			.filter((c) => reviewOf(c) !== null)
			.map(({ sha, short }) => ({ sha, short, paths: pathsOf(sha) }));

	/** The slice file that owns the round `fix` ended, on the line of `tip`. */
	const ownerOf = (fix: FixCommit, tip: Rev): RepoPath | undefined => {
		const owners = scopes()
			.flatMap(({ file, rounds }) => rounds.map((round) => ({ file, round })))
			.sort((a, b) => a.round - b.round);
		const rounds = context.accepted
			.filter((commit) => history.holds(tip, commit))
			.map((commit) => fixesAfter(commit, tip))
			.reduce((a, b) => (b.length > a.length ? b : a), []);
		const at = rounds.findIndex(({ sha }) => sha === fix.sha);
		return (owners[at] ?? owners.at(-1))?.file ?? files.at(-1);
	};

	/** Why `fix`, on the line of `tip`, reaches the slice of `scope`, or null. */
	const reachedBy = (
		fix: FixCommit,
		scope: SliceScope,
		tip: Rev,
	): string | null => {
		const path = touchedBy(fix, scope);
		if (path !== undefined)
			return `fix commit ${fix.short} changed ${path} after it was accepted`;
		if (scope.unsure !== null)
			return `fix commit ${fix.short} came after it was accepted and may have changed it: ${scope.unsure}`;
		const isLoose = scopes().every((s) => touchedBy(fix, s) === undefined);
		return isLoose && ownerOf(fix, tip) === scope.file
			? `fix commit ${fix.short} came after it was accepted, and this slice owns that fix round`
			: null;
	};

	/** What the fix commits after `commit` on the line of `tip` do to the slice `file`. */
	const verdictAt = (file: RepoPath, commit: Rev, tip: Rev): FixVerdict => {
		const fixes = fixesAfter(commit, tip);
		const last = fixes.at(-1);
		const scope = last && scopes().find((s) => s.file === file);
		if (scope === undefined) return {};
		for (const fix of fixes) {
			const reached = reachedBy(fix, scope, tip);
			if (reached !== null) return { reached };
		}
		return scope.leftOut === ""
			? {}
			: {
					note: `fix commit ${last?.short} touched no file of its write-set; ${scope.leftOut}`,
				};
	};

	return (file: RepoPath, commit: Rev, tips: readonly Rev[]): FixVerdict => {
		const verdicts = tips.map((tip) => verdictAt(file, commit, tip));
		return (
			verdicts.find((v) => v.reached !== undefined) ??
			verdicts.find((v) => v.note !== undefined) ??
			{}
		);
	};
};
