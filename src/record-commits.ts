// record-commits.ts: the commits that only keep Odin's own records in git, where a
// repository tracks `.odin/`: a review, a validation report, an acceptance, evidence. The
// work under one is the work it stands on, so it makes no review, validation or proof old.
//
// A commit is one only when every path it changes, the old side of a move too, is under
// RECORDS at the top of the repository. What Odin reads as rules (`config.json`, `rules/`,
// `ratchets/`, decisions, lessons, guidance) is no record: changing it changes what a
// review would say. Neither is a merge, a commit that changes nothing, or a fix commit (a
// `Review:` trailer), whose review is owed again whatever it changed.
//
// Importable: isRecordCommit, workUnder.

import { commitsIn } from "../skills/_shared/commit-marks.mjs";
import { gitProblem } from "./git.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import { readGit } from "./status-git.ts";

const RECORDS = [
	".odin/artifacts/",
	".odin/evidence/",
	".odin/decisions/log/",
	".odin/maps/",
] as const;

const isRecord = (path: string): boolean =>
	RECORDS.some((folder) => path.startsWith(folder));

/** Every path the commit changes against its one parent; none for a merge. */
const pathsOf = (root: AbsPath, sha: Rev): readonly string[] => {
	const run = readGit(root, [
		"diff-tree",
		"--root",
		"--no-commit-id",
		"--name-only",
		"--no-renames",
		"-r",
		"-z",
		sha,
	]);
	if (!run.ok) throw new Error(`cannot read ${sha}: ${gitProblem(run)}`);
	return run.stdout.split("\0").filter(Boolean);
};

/** The commit before a record commit, or null when `sha` is none. */
const parentUnder = (root: AbsPath, sha: Rev): Rev | null => {
	const paths = pathsOf(root, sha);
	if (paths.length === 0 || !paths.every(isRecord)) return null;
	const run = readGit(root, ["rev-parse", "--verify", "-q", `${sha}^`]);
	if (!run.ok) return null;
	const parent = run.stdout.trim();
	const isFix = commitsIn(root, parent, sha).some((c) => c.reviews.length > 0);
	return isFix ? null : parent;
};

/** True when the commit only adds or changes Odin's own records (see the header). */
export const isRecordCommit = (root: AbsPath, sha: Rev): boolean =>
	parentUnder(root, sha) !== null;

/** The newest commit at or under `tip` that is no record commit: the work itself. */
export const workUnder = (root: AbsPath, tip: Rev): Rev => {
	let work = tip;
	for (
		let under = parentUnder(root, work);
		under !== null;
		under = parentUnder(root, work)
	)
		work = under;
	return work;
};
