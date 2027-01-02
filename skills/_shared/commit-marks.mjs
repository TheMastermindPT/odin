// commit-marks.mjs — the one reading of a range's commits that both the PR summary
// (pr-summary.mjs) and the Evidence Card (`odin evidence`) use, so the two can never
// disagree on which commit is a slice commit and which is a fix commit (D25, D31).
//
// A fix commit carries a `Review: <review path>` trailer, its only marker; a review
// path anywhere else in a message marks nothing, and a `Review:` value that is not a
// review path is broken in both callers (it throws), never a quiet slice commit. Only the
// review file of another tool, in a commit from before Odin that nobody can correct any
// more, marks nothing (odin#123). The evidence paragraphs a slice commit's message may
// carry start with one of LABELS (S12/S13 commits use TDD:/Gates:, S14/S15 Red:/Green:).
//
// Importable: LABELS, isOfAnotherTool, git, commitsIn, commitsSince, reviewOf, evidenceOf.

import { spawnSync } from "node:child_process";
import { askOnce } from "./git-once.mjs";

export const LABELS = Object.freeze([
	"Contract:",
	"Red:",
	"Green:",
	"TDD:",
	"Gates:",
	"Evidence:",
]);
const REVIEW_PATH = /^\.odin\/artifacts\/reviews\/[^\s]+\.md$/;

/** True for a `Review:` value that names a Markdown file in the dot folder of another tool
    (`.old-flow/evidence/review-1.md`). A folder that looks like a misspelt `.odin` (at most
    one of its letters missing, and about as long) is none. */
export const isOfAnotherTool = (value) => {
	const folder = /^\.([^\s/]+)\/\S+\.md$/.exec(value)?.[1].toLowerCase();
	if (folder === undefined || folder === "odin") return false;
	const missing = [..."odin"].filter((letter) => !folder.includes(letter));
	return missing.length > 1 || folder.length > 6;
};

/** git's `{ status, out, err }` in `cwd` (English messages), asked once inside askingOnce
    (git-once.mjs); throws when git could not run. */
export const git = (cwd, args) => askOnce(cwd, args, () => runGit(cwd, args));

function runGit(cwd, args) {
	const res = spawnSync("git", args, {
		cwd,
		encoding: "utf-8",
		env: { ...process.env, LC_ALL: "C" },
		windowsHide: true,
		maxBuffer: 64 * 1024 * 1024,
	});
	if (res.error) throw new Error(`git could not run (${res.error.message})`);
	return {
		status: res.status,
		out: (res.stdout ?? "").replaceAll("\r\n", "\n"),
		err: (res.stderr ?? "").trim(),
	};
}

/** One `git log` entry as `{ sha, short, message, reviews }`. */
const entryOf = (entry) => {
	const [sha, short, message, trailers] = entry.split("\0");
	const reviews = trailers
		.split("\n")
		.map((value) => value.trim())
		.filter((value) => value !== "" && !isOfAnotherTool(value));
	return { sha, short, message: message.trim(), reviews };
};

/** `[{ sha, short, message, reviews }]` for the non-merge commits of `base..head`
    (head defaults to HEAD), oldest first, [] for an empty range; `reviews` holds the
    values of the commit's `Review:` trailers, as git parses them, without those of
    another tool. `options` are more
    `git log` options. Throws when git fails. */
export function commitsIn(cwd, base, head = "HEAD", options = []) {
	const res = git(cwd, [
		"log",
		"--reverse",
		"--no-merges",
		...options,
		"--format=%H%x00%h%x00%B%x00%(trailers:key=Review,valueonly)%x1e",
		`${base}..${head}`,
	]);
	if (res.status !== 0)
		throw new Error(`git log failed: ${res.err.split("\n")[0]}`);
	return res.out
		.split("\x1e")
		.map((entry) => entry.replace(/^\n+/, ""))
		.filter(Boolean)
		.map(entryOf);
}

/** commitsIn, throwing on an empty range. */
export function commitsSince(cwd, base, head = "HEAD") {
	const commits = commitsIn(cwd, base, head);
	if (commits.length === 0) throw new Error(`no commits in ${base}..${head}`);
	return commits;
}

/** The review a fix commit names, or null for a slice commit; throws when a
    `Review:` value is not a review path (broken, never a quiet slice commit). */
export function reviewOf({ short, reviews }) {
	const bad = reviews.find((value) => !REVIEW_PATH.test(value));
	if (bad !== undefined)
		throw new Error(
			`${short} has a Review trailer that is not a review path (${bad})`,
		);
	return reviews[0] ?? null;
}

/** The message's evidence paragraphs, in message order (the subject excluded). */
export function evidenceOf(message) {
	return message
		.split(/\n[ \t]*\n/)
		.slice(1)
		.filter((para) => LABELS.some((label) => para.startsWith(label)));
}
