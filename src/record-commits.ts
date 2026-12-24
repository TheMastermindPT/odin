// record-commits.ts: the commits that only keep Odin's own records in git, where a
// repository tracks `.odin/`: a review, a validation report, an acceptance, evidence. The
// work under one is the work it stands on, so it makes no review, validation or proof old.
//
// A commit is one only when every path it changes, the old side of a move too, is under
// RECORDS at the top of the repository. What Odin reads as rules (`config.json`, `rules/`,
// `ratchets/`, decisions, lessons, guidance) is no record: changing it changes what a
// review would say. So does changing the text of a contract file that was there before (an
// intent, a slice file, a flat design), its frontmatter, Developer Context and TDD
// Evidence aside. Neither is a merge, a commit that changes nothing, or a fix commit (a
// `Review:` trailer), whose review is owed again whatever it changed.
//
// The history is read a stretch of first parents at a time and kept for the process: what
// a commit changed never changes.
//
// Importable: isRecordCommit, workUnder.

import { gitProblem } from "./git.ts";
import type { AbsPath, Rev } from "./packet-types.ts";
import { normativeOf } from "./packet-writeset.ts";
import { readGit } from "./status-git.ts";

const RECORDS = [
	".odin/artifacts/",
	".odin/evidence/",
	".odin/decisions/log/",
	".odin/maps/",
] as const;

const CONTRACT_FILE =
	/^\.odin\/artifacts\/(?:features\/[^/]+\/(?:intent|slices\/[^/]+)|designs\/[^/]+)\.md$/;

/** How many commits one `git log` reads. */
const STRETCH = 100;

/** A path a commit changed, and git's letter for how (`A` for a new one). */
type Changed = { readonly how: string; readonly path: string };

type Commit = {
	readonly sha: Rev;
	readonly parents: readonly Rev[];
	readonly isFix: boolean;
	readonly changed: readonly Changed[];
};

/** A commit of the repository at `root`, by its full id. */
type At = { readonly root: AbsPath; readonly sha: Rev };

const isRecord = ({ path }: Changed): boolean =>
	RECORDS.some((folder) => path.startsWith(folder));

/** The `<letter> NUL <path> NUL` pairs of `git log --name-status -z`. */
const changedIn = (fields: readonly string[]): Changed[] => {
	const pairs: Changed[] = [];
	for (let i = 0; i + 1 < fields.length; i += 2)
		pairs.push({ how: fields[i] ?? "", path: fields[i + 1] ?? "" });
	return pairs;
};

/** One entry of the log below; one that names no commit throws. */
const commitOf = (entry: string): Commit => {
	const [sha = "", parents = "", reviews = "", ...rest] = entry.split("\0");
	if (!/^[0-9a-f]{40,64}$/.test(sha))
		throw new Error("cannot read git log: an entry names no commit");
	// git ends the header with a NUL and a newline before the first change.
	const changes = rest.join("\0").replace(/^\0*\n?/, "");
	return {
		sha,
		parents: parents.split(" ").filter(Boolean),
		isFix: reviews.trim() !== "",
		changed: changedIn(changes.split("\0")),
	};
};

/** The commit and its first parents before it, as many as one stretch holds. */
const stretchFrom = ({ root, sha }: At): readonly Commit[] => {
	const run = readGit(root, [
		"log",
		"-z",
		"--first-parent",
		"--name-status",
		"--no-renames",
		"--ignore-submodules=none",
		"--no-show-signature",
		`--max-count=${STRETCH}`,
		"--format=%x1e%H%x00%P%x00%(trailers:key=Review,valueonly)%x00",
		sha,
		"--",
	]);
	if (!run.ok) throw new Error(`cannot read ${sha}: ${gitProblem(run)}`);
	return run.stdout.split("\x1e").slice(1).map(commitOf);
};

/** The contract text of `path` at a commit, or null when it cannot be read there. */
const contractAt = ({ root, sha }: At, path: string): string | null => {
	const run = readGit(root, ["cat-file", "blob", `${sha}:${path}`]);
	return run.ok ? normativeOf(run.stdout.replaceAll("\r\n", "\n")) : null;
};

/** True when the change leaves every contract that was there before as it was. */
const keepsContract = (at: At, parent: Rev, { how, path }: Changed) => {
	if (how === "A" || !CONTRACT_FILE.test(path)) return true;
	const before = contractAt({ ...at, sha: parent }, path);
	return before !== null && before === contractAt(at, path);
};

/** What the commit stands on when it is a record commit, else null. */
const underOf = (at: At, { parents, isFix, changed }: Commit): Rev | null => {
	const [parent = ""] = parents;
	if (parents.length !== 1 || isFix) return null;
	if (changed.length === 0 || !changed.every(isRecord)) return null;
	return changed.every((c) => keepsContract(at, parent, c)) ? parent : null;
};

const commits = new Map<string, Commit>();
const unders = new Map<string, Rev | null>();
const keyOf = ({ root, sha }: At): string => `${root}\0${sha}`;

const commitAt = (at: At): Commit => {
	const kept = commits.get(keyOf(at));
	if (kept !== undefined) return kept;
	for (const commit of stretchFrom(at))
		commits.set(keyOf({ root: at.root, sha: commit.sha }), commit);
	const found = commits.get(keyOf(at));
	if (found === undefined) throw new Error(`cannot read ${at.sha}: no commit`);
	return found;
};

/** The commit before the record commit, or null when it is none. */
const parentUnder = (at: At): Rev | null => {
	const kept = unders.get(keyOf(at));
	if (kept !== undefined) return kept;
	const under = underOf(at, commitAt(at));
	unders.set(keyOf(at), under);
	return under;
};

/** True when the commit only adds or changes Odin's own records (see the header). */
export const isRecordCommit = (root: AbsPath, sha: Rev): boolean =>
	parentUnder({ root, sha }) !== null;

/** The newest commit at or under `tip` that is no record commit: the work itself. */
export const workUnder = (root: AbsPath, tip: Rev): Rev => {
	let sha = tip;
	for (
		let under = parentUnder({ root, sha });
		under !== null;
		under = parentUnder({ root, sha })
	)
		sha = under;
	return sha;
};
