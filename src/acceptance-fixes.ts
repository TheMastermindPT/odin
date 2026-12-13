// acceptance-fixes.ts: which slices of a feature a deep-review fix commit reaches, for
// acceptance-state.ts. A fix commit carries a `Review:` trailer (commit-marks.mjs). It
// reaches
//   - every slice whose write-set allows a path it changed (packet-writeset.ts, the
//     feature's own `.odin/` files aside);
//   - when no slice's does, the slice that owns the round: the file holding its `Test
//     Contract: fix<N>`. A commit does not say its N, so the feature's fix commits,
//     oldest first from its first accepted commit, are paired with its fix contracts in
//     number order (a commit past the last contract goes to the last one). With no fix
//     contract at all it is the last slice file, where the workflow puts them.
// So a fix commit always reaches some slice: it is never dropped in silence. Only the
// commits made on the branch itself are read (`--first-parent`): a merge that brings in
// another feature's fix commits changes nothing here.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isAncestor } from "../skills/_shared/acceptance.mjs";
import { commitsIn, reviewOf } from "../skills/_shared/commit-marks.mjs";
import { contractSections } from "../skills/_shared/test-contract.mjs";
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

type FixCommit = {
	readonly sha: string;
	readonly short: string;
	readonly paths: readonly RepoPath[];
};

/** What one slice file says about fixes: the write-set it declares and the numbers of
    the fix rounds it holds contracts for. */
type SliceScope = {
	readonly file: RepoPath;
	readonly writeSet: readonly RepoPath[];
	readonly rounds: readonly number[];
};

const FIX_ID = /^fix(\d+)$/;

/** What the fix commits of one feature are judged with. */
export type FixContext = {
	/** The worktree git runs in. */
	readonly root: AbsPath;
	/** The folder the slice files are read under. */
	readonly home: AbsPath;
	readonly feature: Slug;
	/** The feature's slice files, in order. */
	readonly files: readonly RepoPath[];
	/** Every commit an acceptance record of the feature names. */
	readonly accepted: () => readonly Rev[];
};

/** `make`, called on first use only, its value kept. */
const once = <T>(make: () => T): (() => T) => {
	let kept: { readonly value: T } | undefined;
	return () => {
		kept ??= { value: make() };
		return kept.value;
	};
};

const scopeOf = (
	{ home }: FixContext,
	file: RepoPath,
	isTracked: ReturnType<typeof trackedAt>,
): SliceScope => {
	const text = readFileSync(join(home, file), "utf-8");
	// A fix round's contract sits in Developer Context, which normativeOf leaves out.
	const normative = normativeOf(text);
	const behaviors = contractSections(normative).flatMap(
		({ id }) => contractOf(normative, id).behaviors,
	);
	return {
		file,
		writeSet: declaredWriteSet(normative, behaviors, isTracked).paths,
		rounds: contractSections(text).flatMap(({ id }) => {
			const round = FIX_ID.exec(id);
			return round ? [Number(round[1])] : [];
		}),
	};
};

/** A reader of one feature's fix commits. Each call throws when git or a slice file
    cannot be read, or a `Review:` trailer is no review path. */
export const fixReader = (context: FixContext) => {
	const { root, feature, files } = context;
	const scopes = once(() => {
		const isTracked = trackedAt(root, [null], []);
		return files.map((file) => scopeOf(context, file, isTracked));
	});
	const ranges = new Map<string, readonly FixCommit[]>();

	/** The fix commits of `commit..tip`, oldest first. */
	const fixesIn = (commit: Rev, tip: Rev): readonly FixCommit[] => {
		const key = `${commit}..${tip}`;
		const known = ranges.get(key);
		if (known) return known;
		const fixes = commitsIn(root, commit, tip, ["--first-parent"])
			.filter((c) => reviewOf(c) !== null)
			.map(({ sha, short }) => ({
				sha,
				short,
				paths: changedFiles(root, `${sha}^`, sha)
					.map((f) => f.path)
					.filter((path) => !isFeatureOwn(feature, path)),
			}));
		ranges.set(key, fixes);
		return fixes;
	};

	/** The slice file that owns the round `fix` ended, on the history up to `tip`. */
	const ownerOf = (fix: FixCommit, tip: Rev): RepoPath | undefined => {
		const owners = scopes()
			.flatMap(({ file, rounds }) => rounds.map((round) => ({ file, round })))
			.sort((a, b) => a.round - b.round);
		const history = context
			.accepted()
			.filter((commit) => isAncestor(root, commit, tip))
			.map((commit) => fixesIn(commit, tip))
			.reduce((a, b) => (b.length > a.length ? b : a), []);
		const at = history.findIndex(({ sha }) => sha === fix.sha);
		return (owners[at] ?? owners.at(-1))?.file ?? files.at(-1);
	};

	/** Why the first fix commit of `commit..tip` that reaches the slice `file` does, or
	    null when none does. */
	const reaches = (file: RepoPath, commit: Rev, tip: Rev): string | null => {
		for (const fix of fixesIn(commit, tip)) {
			const touched = (scope: SliceScope) =>
				fix.paths.find((path) => scope.writeSet.some((e) => allows(e, path)));
			const path = scopes()
				.filter((scope) => scope.file === file)
				.map(touched)
				.find((found) => found !== undefined);
			if (path !== undefined)
				return `fix commit ${fix.short} changed ${path} after it was accepted`;
			if (scopes().every((scope) => touched(scope) === undefined))
				if (ownerOf(fix, tip) === file)
					return `fix commit ${fix.short} came after it was accepted, and this slice owns that fix round`;
		}
		return null;
	};

	return { reaches };
};
