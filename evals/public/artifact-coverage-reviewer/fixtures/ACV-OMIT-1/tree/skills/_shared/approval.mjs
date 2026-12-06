// approval.mjs — the one call per approval step (candidate-workflow.md **Intent And
// Brief**). Agents never compute hashes or copy approved files by hand, and the developer
// is asked only when the append-only rule says the approval no longer holds.
//
// CLI, run only as the entry point:
//   node approval.mjs check  <artifact.md>
//   node approval.mjs record <artifact.md> [--slice <id>]...
//
// check: compares the artifact with its newest approved copy (append-only.mjs). The newest
//   is the latest recorded: each copy's sidecar `approved-<content_hash>.json` holds its
//   `recorded_at`; a copy without one (recorded before sidecars) counts from the commit that
//   added it. File times are never the order, since git does not keep them
//   (issue draft 20261123-163840-6e36ac6d). When two different copies are equally newest, or
//   several copies exist and one has neither a sidecar nor a commit, nobody can tell which
//   approval governs: `approval: ask` with `reason: cannot tell which approved copy is the
//   latest:`. A lone copy governs whatever its date. A sidecar's `file_sha256` (the
//   sha256 of the copy with CRLF read as LF) must match its copy: an approved copy edited
//   after it was recorded is broken, never a verdict. An older sidecar without one is fine.
//   - `approval: keep` (exit 0): only allowed additions; the artifact is validated and
//     re-stamped, and nobody is asked.
//   - `approval: ask` (exit 1): no approved copy yet (`reason: no approved copy yet`), or
//     changes beyond the rule, one `change:` line each, to show the developer verbatim.
//   - `approval: invalid` (exit 1): the additions keep the approval but the artifact fails
//     validation; one `error:` line each.
// record: after the developer approved, runs validate-artifact --finalizing (with the
//   `--slice` options given), stamps `content_hash`, and saves the exact file as
//   `approved-<content_hash>.md` in the artifact's evidence folder (validate-artifact.mjs
//   approvedCopyDir: `.odin/evidence/<stem>/`, or for a file of a feature folder
//   `.odin/evidence/features/<slug>/<path without .md>/`), with its sidecar
//   `approved-<content_hash>.json` (`content_hash`, `file_sha256`, `recorded_at`).
//   `recorded_at` is never earlier than 1 ms after the newest existing copy's, so two
//   quick records never tie. Prints `approval: recorded`, `content_hash:` and `copy:`
//   (exit 0), or `approval: invalid` with `error:` lines (exit 1).
// A broken call (usage, unreadable artifact, git failing, a tampered copy) prints
// `approval: broken: <detail>` on stderr and exits 2, never a verdict.
//
// Importable: checkApproval, inspectApproval (read-only: no validation, no stamp),
// recordApproval, approvalFile (structured results; they throw on a broken call).

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { appendOnlyProblems } from "./append-only.mjs";
import { isMain } from "./is-main.mjs";
import { realArg, useRealCwd } from "./real-path.mjs";
import {
	approvedCopies,
	approvedCopyDir,
	contentHashOf,
	stampArtifact,
	validateArtifact,
} from "./validate-artifact.mjs";

/** The sidecar of an approved copy: `approved-<content_hash>.json` beside it. */
const sidecarOf = (copy) => copy.replace(/\.md$/, ".json");

/** sha256 of the file at `path` with CRLF read as LF, so a checkout that converts line
    ends keeps the same hash. */
const fileSha256 = (path) =>
	createHash("sha256")
		.update(readFileSync(path, "utf-8").replace(/\r\n/g, "\n"))
		.digest("hex");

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
const sidecarTime = (copy) => {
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

/** The approved copies of `artifact` with when each was recorded. */
const datedCopies = (artifact) =>
	approvedCopies(artifact).map((path) => ({
		path,
		at: recordedAt(path),
		name: basename(path),
	}));

/** The newest approved copy of `artifact` (the latest approval governs): `{ path }`,
    `{ tied: [paths] }` when copies of different content are equally newest,
    `{ undated: [paths] }` when several copies exist and some have no recorded time
    (no sidecar, never committed), or `{}`. A lone copy needs no date. */
const newestApprovedCopy = (artifact) => {
	const copies = datedCopies(artifact);
	if (copies.length === 1) return { path: copies[0].path };
	const undated = copies.filter((c) => c.at === undefined);
	if (undated.length) return { undated: undated.map((c) => c.path) };
	const [first, ...rest] = copies.sort((a, b) => b.at - a.at);
	if (!first) return {};
	const tied = rest.filter((c) => c.at === first.at && c.name !== first.name);
	return tied.length
		? { tied: [first, ...tied].map((c) => c.path) }
		: { path: first.path };
};

/** Validate (without the old hash, which is about to change) and stamp. */
const validateAndStamp = (artifact, root, options) => {
	const { errors } = validateArtifact(artifact, root, {
		verifyHash: false,
		...options,
	});
	return errors.length ? { errors } : { hash: stampArtifact(artifact) };
};

const ask = (reason, changes = []) => ({ decision: "ask", reason, changes });

/** Why the newest approved copy cannot be told, or null when one governs. */
const unknownLatest = ({ tied, undated }) => {
	if (undated)
		return `cannot tell which approved copy is the latest: no recorded time (no sidecar, never committed) for ${undated.join(", ")}`;
	if (tied)
		return `cannot tell which approved copy is the latest: ${tied.join(", ")}`;
	return null;
};

/** Does `artifact` keep its approval? `{ decision: "keep", copy, contentHash }`,
    `{ decision: "ask", reason, changes }` or `{ decision: "invalid", errors }`; throws
    on a broken call. `root` resolves a `parent:` (validate-artifact.mjs). */
export const checkApproval = (artifact, root = process.cwd()) => {
	const newest = newestApprovedCopy(artifact);
	const unknown = unknownLatest(newest);
	if (unknown) return ask(unknown);
	if (!newest.path) return ask("no approved copy yet (first approval)");
	const problems = appendOnlyProblems(newest.path, artifact);
	if (problems.length)
		return ask(
			`changes beyond the append-only rule since ${newest.path}`,
			problems,
		);
	const { errors, hash } = validateAndStamp(artifact, root, {});
	if (errors) return { decision: "invalid", errors };
	return { decision: "keep", copy: newest.path, contentHash: hash };
};

const bodyHashOf = (path) =>
	contentHashOf(readFileSync(path, "utf-8").replace(/\r\n/g, "\n"));

/** Read-only checkApproval: what the newest approved copy says about `artifact`, with
    nothing validated or stamped. `{ state: "none" }`, `{ state: "unknown", reason }`
    (which copy governs cannot be told), `{ state: "matches", copy }` (same body),
    `{ state: "append-only", copy }` (only allowed additions: check would keep) or
    `{ state: "reopens", copy, changes }`; throws on a broken call (a tampered copy). */
export const inspectApproval = (artifact) => {
	const newest = newestApprovedCopy(artifact);
	const unknown = unknownLatest(newest);
	if (unknown) return { state: "unknown", reason: unknown };
	if (!newest.path) return { state: "none" };
	const copy = newest.path;
	// Same bytes (line ends aside) is a match. A body match alone is not: the body hash
	// skips the frontmatter, where a lowered `lane:` or a changed `parent:` reopens
	// approval just as `check` says.
	if (fileSha256(copy) === fileSha256(artifact))
		return { state: "matches", copy };
	const changes = appendOnlyProblems(copy, artifact);
	if (changes.length) return { state: "reopens", copy, changes };
	return bodyHashOf(copy) === bodyHashOf(artifact)
		? { state: "matches", copy }
		: { state: "append-only", copy };
};

/** The `recorded_at` of a new copy: now, or 1 ms after the newest existing copy when
    that is not earlier (a clock step back, or two records within one ms). */
const nextRecordedAt = (artifact) => {
	const times = datedCopies(artifact)
		.map((c) => c.at)
		.filter((at) => at !== undefined);
	return new Date(Math.max(Date.now(), ...times.map((at) => at + 1)));
};

/** Record the developer's approval of `artifact`: `{ decision: "recorded", copy,
    contentHash }` or `{ decision: "invalid", errors }`; throws on a broken call. */
export const recordApproval = (artifact, slices = [], root = process.cwd()) => {
	const dir = approvedCopyDir(artifact);
	if (!dir) throw new Error(`not under .odin/artifacts/: ${artifact}`);
	const at = nextRecordedAt(artifact);
	const { errors, hash } = validateAndStamp(artifact, root, {
		finalizing: true,
		slices,
	});
	if (errors) return { decision: "invalid", errors };
	mkdirSync(dir, { recursive: true });
	const copy = join(dir, `approved-${hash}.md`);
	copyFileSync(artifact, copy);
	const recorded = {
		content_hash: hash,
		file_sha256: fileSha256(copy),
		recorded_at: at.toISOString(),
	};
	writeFileSync(sidecarOf(copy), `${JSON.stringify(recorded, null, 2)}\n`);
	return { decision: "recorded", copy, contentHash: hash };
};

/** `file` made absolute on `cwd`; throws unless it is a readable file. */
export const approvalFile = (file, cwd = process.cwd()) => {
	const artifact = realArg(file, cwd);
	if (!existsSync(artifact) || !statSync(artifact).isFile())
		throw new Error(`artifact is not a readable file: ${artifact}`);
	return artifact;
};

const RESULT_LINES = {
	keep: (r) => [`approved copy: ${r.copy}`, `content_hash: ${r.contentHash}`],
	recorded: (r) => [`content_hash: ${r.contentHash}`, `copy: ${r.copy}`],
	ask: (r) => [`reason: ${r.reason}`, ...r.changes.map((c) => `change: ${c}`)],
	invalid: (r) => r.errors.map((e) => `error: ${e}`),
};

/** The CLI's text and exit code for a check or record result. */
const formatApproval = (result) => ({
	code: ["keep", "recorded"].includes(result.decision) ? 0 : 1,
	text: [
		`approval: ${result.decision}`,
		...RESULT_LINES[result.decision](result),
	].join("\n"),
});

/** True when `value` can be an option's value: present and not another option. */
const isValue = (value) => Boolean(value) && !value.startsWith("--");

/** `--slice <id>` values; throws on any other option or a missing value. */
const slicesOf = (rest) => {
	const slices = [];
	for (let i = 0; i < rest.length; i += 2) {
		const [flag, value] = [rest[i], rest[i + 1]];
		if (flag !== "--slice" || !isValue(value))
			throw new Error(`unexpected argument: ${flag}`);
		slices.push(value);
	}
	return slices;
};

const USAGE =
	"usage: approval.mjs check <artifact.md> | record <artifact.md> [--slice <id>]...";

/** The result for one call; throws on a broken call. */
const run = ([command, file, ...rest]) => {
	if (!["check", "record"].includes(command) || !file) throw new Error(USAGE);
	const artifact = approvalFile(file);
	if (command === "check") {
		if (rest.length) throw new Error(USAGE);
		return checkApproval(artifact);
	}
	return recordApproval(artifact, slicesOf(rest));
};

if (isMain(import.meta.url)) {
	try {
		// Canonical cwd and paths (real-path.mjs): git names worktrees in their long form.
		useRealCwd();
		const { code, text } = formatApproval(run(process.argv.slice(2)));
		process.stdout.write(`${text}\n`);
		process.exitCode = code;
	} catch (error) {
		process.stderr.write(`approval: broken: ${error.message}\n`);
		process.exitCode = 2;
	}
}
