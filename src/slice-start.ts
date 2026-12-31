// slice-start.ts: where the work of a later slice starts after the commit the slice before
// it was accepted at. One rule: on the feature's own line, the newest commit that merges the
// target, or where the full suite passed above such a merge (a repair of it), as long as no
// commit up to it is the slice's own. So a loose commit before a merge, a repair, and a
// merge after a repair are none of the slice's work. Whether a merge solved by hand is good
// is not asked here: hand-merge.ts asks for the full suite, and nothing goes on without it.
//
// A slice's own commits are those with its `Odin-Slice: <feature>/<slice>` trailer. On a
// branch where no commit has a trailer of the feature, they are those that change a test
// file its contracts name; and when they name none, nothing tells, so every commit that is
// no record of Odin's own (record-commits.ts) counts as the slice's.
//
// Importable: startAfter, sliceWork, hasOwnTrailer, branchTrailers, SliceWork.

import { basename } from "node:path";
import {
	judgeSuite,
	readSuiteRuns,
	suiteProofAt,
} from "../skills/_shared/suite-runs.mjs";
import {
	contractSections,
	parseTestContract,
} from "../skills/_shared/test-contract.mjs";
import { pastFixes } from "./fix-base.ts";
import { gitProblem } from "./git.ts";
import { integrationRefs } from "./integration-refs.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import { changedFiles } from "./packet-writeset.ts";
import { isRecordCommit } from "./record-commits.ts";
import { readGit } from "./status-git.ts";
import { lineOf, targetMergesIn } from "./target-merge.ts";

/** What tells a slice's own commits. */
export type SliceWork = {
	/** What the trailers of the feature's commits start with. */
	readonly prefix: string;
	/** The values of its own trailer: by its file's name or a contract of it. */
	readonly names: readonly string[];
	readonly testFiles: readonly string[];
};

/** The same for the slice file `file` with the text `text`, of the feature `slug` (null: a
    flat brief, whose slug is the name of its file). */
export const sliceWork = ({
	slug,
	file,
	text,
}: {
	readonly slug: string | null;
	readonly file: string;
	readonly text: string;
}): SliceWork => {
	const name = basename(file, ".md");
	const ids = contractSections(text).map(({ id }) => id);
	const prefix = `${slug ?? name}/`;
	return {
		prefix,
		names: [name, name.replace(/^\d+-/, ""), ...ids].map(
			(id) => `${prefix}${id}`,
		),
		testFiles: ids.flatMap((id) =>
			parseTestContract(text, id).behaviors.flatMap(({ tests }) =>
				tests.map(({ path }) => path),
			),
		),
	};
};

/** The `Odin-Slice:` trailers of the commits `range` picks. */
const trailersIn = (root: AbsPath, range: readonly string[]): string[] => {
	const format = "--format=%(trailers:key=Odin-Slice,valueonly)";
	const run = readGit(root, ["log", format, ...range]);
	if (!run.ok)
		throw new Error(`cannot read ${range.join(" ")}: ${gitProblem(run)}`);
	return run.stdout
		.split("\n")
		.map((line) => line.trim())
		.filter(Boolean);
};

/** Tells whether a commit has the slice's own trailer. A merge of another branch holds the
    commits it brings in. */
export const hasOwnTrailer =
	(root: AbsPath, work: SliceWork) =>
	(sha: Rev): boolean =>
		trailersIn(root, [`${sha}^..${sha}`]).some((value) =>
			work.names.includes(value),
		);

/** The `Odin-Slice:` trailers of the commits up to `tip` that the target does not hold. */
export const branchTrailers = (root: AbsPath, tip: Rev): string[] =>
	trailersIn(root, [tip, "--not", ...integrationRefs(root)]);

/** Tells whether a commit on the way to `tip` is the slice's own (see the header). */
const ownCommits = (root: AbsPath, tip: Rev, work: SliceWork) => {
	const hasTrailers = branchTrailers(root, tip).some((value) =>
		value.startsWith(work.prefix),
	);
	if (hasTrailers) return hasOwnTrailer(root, work);
	if (work.testFiles.length === 0)
		return (sha: Rev): boolean => !isRecordCommit(root, sha);
	return (sha: Rev): boolean =>
		changedFiles(root, `${sha}^`, sha).some(({ path }) =>
			work.testFiles.includes(path),
		);
};

/** Tells whether the full suite passed at a commit; never, when that cannot be told. */
const suitePasses = (root: AbsPath) => {
	const proof = suiteProofAt(root);
	if (!("file" in proof)) return () => false;
	const { command, file } = proof;
	const { runs } = readSuiteRuns(file);
	return (commit: Rev): boolean =>
		judgeSuite({ runs, commit, command }).state === "proven";
};

/** Where the work of a later slice starts after `start.base`: past the fixes of earlier
    slices (fix-base.ts), then by the rule of the header. */
export const startAfter = (
	root: AbsPath,
	start: Parameters<typeof pastFixes>[1],
	work: SliceWork,
): Rev => {
	const { candidate } = start;
	const base = pastFixes(root, start);
	const merges = new Set(targetMergesIn(root, { base, tip: candidate }));
	if (merges.size === 0) return base;
	const isOwn = ownCommits(root, candidate, work);
	const isGreen = suitePasses(root);
	let last = base;
	for (const commit of lineOf(root, `${base}..${candidate}`)) {
		if (merges.has(commit)) last = commit;
		else if (isOwn(commit)) break;
		else if (last !== base && isGreen(commit)) last = commit;
	}
	return last;
};
