// approval-match.mjs: the one owner of "does this document still match its approval?", and
// of the hashes that question compares. approval.mjs (`odin approve`), validate-artifact.mjs
// (its CLI and the validate-on-write hook), `odin status`, `odin packet` and the slice
// checks all ask here, so no two of them can answer differently about one document.
//
// Two facts, never one for the other:
//   - the stamp (stampOf): does the body still have the `content_hash` its own frontmatter
//     records? A stale stamp says only that the body changed since the last stamp.
//   - the approval (inspectApproval): what the newest approved copy says. It alone decides,
//     by the append-only rule (append-only.mjs): a line added where an approved document
//     may grow makes the stamp stale and keeps the approval.
//
// The newest copy is the latest recorded: its sidecar's `recorded_at`, else the commit that
// added it, never a file time (approval.mjs has the format). A copy that no longer has its
// sidecar's `file_sha256` or the content hash in its own name, a sidecar that cannot be read
// and git failing all throw: a check that broke is never a match (standing rule
// degrade-distinguishes-broken). An older copy with no sidecar has only its name to check:
// it governs while its body still has that hash, but a change to its frontmatter alone
// cannot be seen.
//
// Read-only: nothing here validates, stamps or records.
//
// Importable: contentHashOf, stampOf, fileSha256, askedHashOf, sidecarOf, sidecarTime, datedCopies,
// latestOf, inspectApproval.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { appendOnlyProblems } from "./append-only.mjs";
import { approvedCopies } from "./approval-copies.mjs";
import { splitFrontmatter } from "./frontmatter.mjs";

const lf = (text) => text.replace(/\r\n/g, "\n");
const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** The `content_hash` an artifact's text has: its body's hash, CRLF read as LF and
    trailing whitespace dropped, so formatting churn is no change. */
export const contentHashOf = (text) =>
	sha256(lf(splitFrontmatter(text).body).trimEnd());

const bodyHashOf = (path) => contentHashOf(readFileSync(path, "utf-8"));

/** The `content_hash` stamp of an artifact's text against its body: `{ state: "none",
    hash }`, or `fresh` or `stale` with the `recorded` hash too. */
export const stampOf = (text) => {
	const hash = contentHashOf(text);
	const recorded = (splitFrontmatter(text).fm.content_hash ?? "").trim();
	if (recorded === "") return { state: "none", hash };
	return { state: recorded === hash ? "fresh" : "stale", recorded, hash };
};

/** sha256 of the whole file at `path` with CRLF read as LF, so a checkout that converts
    line ends keeps the same hash. */
export const fileSha256 = (path) => sha256(lf(readFileSync(path, "utf-8")));

const FRONTMATTER = /^---\n[\s\S]*?\n---/;

/** The hash of the artifact's `text` that a question about it is about: the whole text,
    CRLF read as LF, without its `content_hash` stamp, which recording an approval
    writes. So the frontmatter counts too, where a lowered `lane:` would hide. */
export const askedHashOf = (text) =>
	sha256(
		lf(text).replace(FRONTMATTER, (block) =>
			block.replace(/^content_hash:.*\n/gm, ""),
		),
	);

/** The sidecar of an approved copy: `approved-<content_hash>.json` beside it. */
export const sidecarOf = (copy) => copy.replace(/\.md$/, ".json");

/** The parsed sidecar of `copy`, or undefined without one; throws when it cannot be read. */
const readSidecar = (copy) => {
	const sidecar = sidecarOf(copy);
	if (!existsSync(sidecar)) return undefined;
	try {
		return JSON.parse(readFileSync(sidecar, "utf-8"));
	} catch {
		throw new Error(`unreadable approval sidecar: ${sidecar}`);
	}
};

/** Throws unless the sidecar's `file_sha256`, when it has one, matches `copy`. */
const verifyCopy = (copy, side) => {
	if (side.file_sha256 === undefined) return;
	if (side.file_sha256 !== fileSha256(copy))
		throw new Error(
			`approved copy changed after it was recorded (file_sha256 mismatch): ${copy}`,
		);
};

/** When the sidecar of `copy` says it was recorded (ms), or undefined without a sidecar.
    A sidecar that cannot be read, or a copy that no longer matches it, is broken. */
export const sidecarTime = (copy) => {
	const side = readSidecar(copy);
	if (side === undefined) return undefined;
	const at = Date.parse(side?.recorded_at);
	if (Number.isNaN(at))
		throw new Error(`unreadable approval sidecar: ${sidecarOf(copy)}`);
	verifyCopy(copy, side);
	return at;
};

/** The commit time (ms) of the commit that added `copy`, or undefined when git never had
    it (untracked, or no repository). Any other git failure is broken. */
const addedAt = (copy) => {
	const res = spawnSync(
		"git",
		["log", "--diff-filter=A", "--format=%ct", "-1", "--", basename(copy)],
		{ cwd: dirname(copy), encoding: "utf-8" },
	);
	if (res.status !== 0) {
		if (/not a git repository/i.test(res.stderr)) return undefined;
		throw new Error(`git log failed: ${res.stderr.trim().split("\n")[0]}`);
	}
	const seconds = res.stdout.trim();
	return seconds ? Number(seconds) * 1000 : undefined;
};

/** When `copy` was recorded: its sidecar, else the commit that added it, else
    undefined. A file time is never used: git does not keep it. */
const recordedAt = (copy) => sidecarTime(copy) ?? addedAt(copy);

const NAMED_BY_HASH = /^approved-([0-9a-f]{64})\.md$/;

/** Throws when `copy` is named by a content hash that its body does not have. */
const verifyName = (copy) => {
	const [, named] = NAMED_BY_HASH.exec(basename(copy)) ?? [];
	if (named !== undefined && named !== bodyHashOf(copy))
		throw new Error(
			`approved copy does not match the content hash in its name: ${copy}`,
		);
};

/** The approved copies of `artifact` with when each was recorded; throws on one that
    changed after it was recorded. */
export const datedCopies = (artifact) =>
	approvedCopies(artifact).map((path) => {
		const at = recordedAt(path);
		verifyName(path);
		return { path, at, name: basename(path) };
	});

/** The latest of `records` (`{ path, at, name }`, `name` standing for the content; the
    one tie rule, shared with acceptance.mjs): `{ path }`, `{ tied: [paths] }` when
    records of different content are equally newest, or `{}` for none. */
export const latestOf = (records) => {
	const [first, ...rest] = records.toSorted((a, b) => b.at - a.at);
	if (!first) return {};
	const tied = rest.filter((r) => r.at === first.at && r.name !== first.name);
	return tied.length
		? { tied: [first, ...tied].map((r) => r.path) }
		: { path: first.path };
};

/** The newest approved copy of `artifact` (the latest approval governs): `{ path }`,
    `{ tied: [paths] }` (latestOf), `{ undated: [paths] }` when several copies exist
    and some have no recorded time (no sidecar, never committed), or `{}`. A lone copy
    needs no date. */
const newestApprovedCopy = (artifact) => {
	const copies = datedCopies(artifact);
	if (copies.length === 1) return { path: copies[0].path };
	const undated = copies.filter((c) => c.at === undefined);
	if (undated.length) return { undated: undated.map((c) => c.path) };
	return latestOf(copies);
};

/** Why the newest approved copy cannot be told, or null when one governs. */
const unknownLatest = ({ tied, undated }) => {
	if (undated)
		return `cannot tell which approved copy is the latest: no recorded time (no sidecar, never committed) for ${undated.join(", ")}`;
	if (tied)
		return `cannot tell which approved copy is the latest: ${tied.join(", ")}`;
	return null;
};

/** What the sidecar of `copy` says about where its approval came from: "recorded"
    (a human answer), "none" (`provenance: null`) or "legacy" (no sidecar, or one
    written before provenance was kept). */
const provenanceState = (copy) => {
	const side = readSidecar(copy);
	if (!side || !Object.hasOwn(side, "provenance")) return "legacy";
	return side.provenance === null ? "none" : "recorded";
};

/** What the newest approved copy says about `artifact`. `{ state: "none" }`, `{ state:
    "unknown", reason }` (which copy governs cannot be told), `{ state: "matches", copy }`
    (same body), `{ state: "append-only", copy }` (only allowed additions) or `{ state:
    "reopens", copy, changes }`, each with a copy also its `provenance`; throws on a
    broken call (a tampered copy). The approval holds in `matches` and `append-only`. */
export const inspectApproval = (artifact) => {
	const newest = newestApprovedCopy(artifact);
	const unknown = unknownLatest(newest);
	if (unknown) return { state: "unknown", reason: unknown };
	if (!newest.path) return { state: "none" };
	const copy = newest.path;
	const provenance = provenanceState(copy);
	// Same bytes (line ends aside) is a match. A body match alone is not: the body hash
	// skips the frontmatter, where a lowered `lane:` or a changed `parent:` reopens
	// approval.
	if (fileSha256(copy) === fileSha256(artifact))
		return { state: "matches", copy, provenance };
	const changes = appendOnlyProblems(copy, artifact);
	if (changes.length) return { state: "reopens", copy, changes, provenance };
	return bodyHashOf(copy) === bodyHashOf(artifact)
		? { state: "matches", copy, provenance }
		: { state: "append-only", copy, provenance };
};
