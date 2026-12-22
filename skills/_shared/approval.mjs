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
//   `approved-<content_hash>.json` (`content_hash`, `file_sha256`, `recorded_at`,
//   `provenance`). `recorded_at` is never earlier than 1 ms after the newest existing
//   copy's, so two quick records never tie. `provenance` (W3c P3) is `{ asked_at,
//   session_id, questions }` from `<git-dir>/odin/last-answer.json`, the latest human
//   answer the cycle hook kept (option labels and question hashes only), when it is from
//   this worktree and at most 15 min old (answerFor: with several features at work
//   through `odin run`, only one that is about this artifact); else `provenance: null` with
//   `provenance_note` saying why (none fresh here, the file unreadable, outside git, git
//   refusing the caller's worktree).
//   inspectApproval says `provenance: recorded | none | legacy` (a sidecar from before). Prints `approval: recorded`, `content_hash:` and `copy:`
//   (exit 0), or `approval: invalid` with `error:` lines (exit 1).
// A broken call (usage, unreadable artifact, git failing, a tampered copy) prints
// `approval: broken: <detail>` on stderr and exits 2, never a verdict.
//
// Importable: checkApproval, inspectApproval (read-only: no validation, no stamp),
// recordApproval, approvalFile (structured results; they throw on a broken call), the
// human-answer rule `odin decide` shares (src/decide.ts): approvalPlaceOf,
// readLastAnswer, isFreshHere, ANSWER_WINDOW_MS, CLOCK_AHEAD_MS, and the record rules
// acceptance.mjs shares: latestOf, nextRecordedAt, provenanceFor, isProvenance,
// sidecarTime.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { appendOnlyProblems } from "./append-only.mjs";
import { cycleShardId } from "./cycles.mjs";
import { isMain } from "./is-main.mjs";
import { realArg, realPosix, useRealCwd } from "./real-path.mjs";
import {
	approvedCopies,
	approvedCopyDir,
	artifactHome,
	contentHashOf,
	stampArtifact,
	validateArtifact,
} from "./validate-artifact.mjs";
import { listWorktrees } from "./worktrees.mjs";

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

/** The approved copies of `artifact` with when each was recorded. */
const datedCopies = (artifact) =>
	approvedCopies(artifact).map((path) => ({
		path,
		at: recordedAt(path),
		name: basename(path),
	}));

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

/** Validate (without the old hash, which is about to change) and stamp. A relative
    `parent:` is resolved from the repository folder holding `artifact` (artifactHome),
    falling back to `root` outside `.odin/artifacts/`. */
const validateAndStamp = (artifact, root, options) => {
	const parentRoot = artifactHome(resolve(root, artifact)) ?? root;
	const { errors } = validateArtifact(artifact, parentRoot, {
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
    on a broken call. A relative `parent:` resolves from the folder holding `artifact`'s
    `.odin/`, falling back to `root` outside `.odin/artifacts/`. */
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
	const provenance = provenanceState(copy);
	// Same bytes (line ends aside) is a match. A body match alone is not: the body hash
	// skips the frontmatter, where a lowered `lane:` or a changed `parent:` reopens
	// approval just as `check` says.
	if (fileSha256(copy) === fileSha256(artifact))
		return { state: "matches", copy, provenance };
	const changes = appendOnlyProblems(copy, artifact);
	if (changes.length) return { state: "reopens", copy, changes, provenance };
	return bodyHashOf(copy) === bodyHashOf(artifact)
		? { state: "matches", copy, provenance }
		: { state: "append-only", copy, provenance };
};

/** What the sidecar of `copy` says about where its approval came from: "recorded"
    (a human answer), "none" (`provenance: null`) or "legacy" (no sidecar, or one
    written before provenance was kept). */
const provenanceState = (copy) => {
	const side = readSidecar(copy);
	if (!side || !Object.hasOwn(side, "provenance")) return "legacy";
	return side.provenance === null ? "none" : "recorded";
};

export const ANSWER_WINDOW_MS = 15 * 60_000;
// An answer stamped a little ahead of this clock (another process's clock) still holds.
export const CLOCK_AHEAD_MS = 5000;

const firstLine = (text) => (text ?? "").trim().split(/\r?\n/)[0];

/** `{ gitDir, commonDir, worktree }` (commonDir and worktree as realPosix) of the
    repository holding `dir`, `{ outside: true }` when there is none, or `{ problem }`. */
const gitPlaceOf = (dir) => {
	const res = spawnSync(
		"git",
		[
			"rev-parse",
			"--path-format=absolute",
			"--git-dir",
			"--show-toplevel",
			"--git-common-dir",
		],
		{
			cwd: dir,
			encoding: "utf-8",
			env: { ...process.env, LC_ALL: "C" },
			windowsHide: true,
		},
	);
	if (res.error) return { problem: `git could not run (${res.error.message})` };
	if (res.status !== 0)
		return /not a git repository/i.test(res.stderr)
			? { outside: true }
			: { problem: `git refused ${dir}: ${firstLine(res.stderr)}` };
	const [gitDir, top, common] = res.stdout.trim().split(/\r?\n/);
	return { gitDir, commonDir: realPosix(common), worktree: realPosix(top) };
};

/** The worktree the approval is recorded from: the caller's `root` when it is a
    checkout of the same repository as `artifact` (a linked worktree whose gitignored
    `.odin/` lives in the main checkout answers in its own worktree, never the main
    one), else the artifact's own (a call from another repository or a plain folder).
    When git refuses the caller's `root` (it is a repository git cannot read), that is
    `{ problem }`, never a silent fall back to the artifact's place. */
const isUsablePlace = (place) => !place.outside && !place.problem;

export const approvalPlaceOf = (artifact, root) => {
	const own = gitPlaceOf(dirname(artifact));
	if (!isUsablePlace(own) || root === undefined) return own;
	const caller = gitPlaceOf(root);
	if (caller.problem)
		return { problem: `git refused the caller's worktree: ${caller.problem}` };
	return caller.commonDir !== undefined &&
		sameWorktree(caller.commonDir, own.commonDir)
		? caller
		: own;
};

const isPlainObject = (value) =>
	value !== null && typeof value === "object" && !Array.isArray(value);

const isTextOrNull = (value) => value === null || typeof value === "string";

/** True when `q` is one question as the cycle hook keeps it. */
const isAnswerRecord = (q) =>
	isPlainObject(q) &&
	isTextOrNull(q.header) &&
	/^[0-9a-f]{64}$/.test(q.question_sha256) &&
	isTextOrNull(q.answer);

/** True when `value` is a provenance as provenanceFor writes it. */
export const isProvenance = (value) =>
	isPlainObject(value) &&
	typeof value.asked_at === "string" &&
	!Number.isNaN(Date.parse(value.asked_at)) &&
	isTextOrNull(value.session_id) &&
	Array.isArray(value.questions) &&
	value.questions.every(isAnswerRecord);

/** True when `last` has the shape the cycle hook writes. */
const isLastAnswer = (last) =>
	isPlainObject(last) &&
	isTextOrNull(last.worktree) &&
	!Number.isNaN(Date.parse(last.at)) &&
	isTextOrNull(last.session_id ?? null) &&
	Array.isArray(last.questions) &&
	last.questions.every(isAnswerRecord);

/** The latest human answer at `file`: `{ last }`, `{ none: true }` when there is no
    file, or `{ problem }` naming why it cannot be used (degrade-distinguishes-broken:
    a broken file is never read as no answer). */
export const readLastAnswer = (file) => {
	if (lstatSync(file, { throwIfNoEntry: false }) === undefined)
		return { none: true };
	if (statSync(file, { throwIfNoEntry: false }) === undefined)
		return { problem: `cannot use ${file}: a link to a missing file` };
	let text;
	try {
		text = readFileSync(file, "utf-8");
	} catch (error) {
		return {
			problem: `cannot read ${file} (${error?.code ?? error?.message})`,
		};
	}
	let last;
	try {
		last = JSON.parse(text);
	} catch {
		return { problem: `cannot use ${file}: not JSON` };
	}
	return isLastAnswer(last)
		? { last }
		: { problem: `cannot use ${file}: malformed (not the cycle hook's shape)` };
};

/** Whether two real posix worktree paths name one folder (any letter case on win32). */
const sameWorktree = (a, b) =>
	process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;

/** Whether `last` is an answer from `worktree` at most `windowMs` old at `now`. An
    answer that names no worktree (given inside `.git` or a bare repository) never is. */
export const isFreshHere = (last, worktree, { now, windowMs }) => {
	if (last.worktree === null) return false;
	const age = now - Date.parse(last.at);
	return (
		sameWorktree(realPosix(last.worktree), worktree) &&
		age >= -CLOCK_AHEAD_MS &&
		age <= windowMs
	);
};

// ---- answers given to `odin run` ----
// An answer that src/run-decision.ts kept names the decision it was given to
// (`decision`), and proves nothing else. One window in the main checkout may ask about
// several features, so what is recorded from there looks for the answer in the worktree
// of the feature, and the main checkout's own last answer may be about another one.

const FEATURE_OF = /\/\.odin\/artifacts\/features\/([^/]+)\//;

const featureOf = (artifact) =>
	FEATURE_OF.exec(realPosix(artifact))?.[1] ?? null;

/** True when the decision that `last` answers is the approval or the acceptance (`kind`)
    of `artifact`. An approval covers every file of the feature that changed. */
const isAbout = ({ decision }, { artifact, kind }) => {
	if (decision?.grants !== kind) return false;
	if (decision.feature !== featureOf(artifact)) return false;
	return (
		kind === "approve" ||
		decision.file === null ||
		sameWorktree(decision.file, realPosix(artifact))
	);
};

/** The linked worktrees of the repository where `odin run` did a step: each its path and
    the text of its log (src/run-log.ts). */
const runsIn = ({ commonDir, worktree }) => {
	const folder = join(commonDir, "odin", "run");
	if (!existsSync(folder)) return [];
	return listWorktrees(worktree)
		.slice(1)
		.map(({ path }) => ({
			path,
			log: join(folder, cycleShardId(path), "steps.jsonl"),
		}))
		.filter(({ path, log }) => existsSync(path) && existsSync(log))
		.map(({ path, log }) => ({ path, log: readFileSync(log, "utf-8") }));
};

/** The answer kept for `artifact` in one of `runs`, the latest, or undefined. */
const keptIn = (runs, about, clock) =>
	runs
		.map(({ path }) => {
			const { gitDir } = gitPlaceOf(path);
			if (gitDir === undefined) return undefined;
			const { last } = readLastAnswer(join(gitDir, "odin", "last-answer.json"));
			return last && isFreshHere(last, realPosix(path), clock)
				? last
				: undefined;
		})
		.filter((last) => last !== undefined && isAbout(last, about))
		.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];

/** For a call from the main checkout: `{ last }` kept for the artifact in its feature's
    worktree, `{ note }` when the main checkout's own last answer may be about another of
    the features that `odin run` moves, or null when that one counts as always. */
const answerElsewhere = (place, about, clock) => {
	if (realPosix(place.gitDir) !== place.commonDir) return null;
	const runs = runsIn(place);
	const last = keptIn(runs, about, clock);
	if (last !== undefined) return { last };
	const feature = featureOf(about.artifact);
	const isItsRun = ({ log }) => log.includes(`"label":"${feature} `);
	return runs.length > 1 && runs.some(isItsRun)
		? {
				note: `several features run here, and no answer is kept for ${feature}: give it with odin run --answer-to first`,
			}
		: null;
};

/** The human answer behind what is recorded about `artifact`: `{ last }` or `{ note }`
    with why there is none. */
const answerFor = (artifact, root, { kind, ...clock }) => {
	const place = approvalPlaceOf(artifact, root);
	if (place.outside) return { note: "outside git repository" };
	if (place.problem) return { note: place.problem };
	const about = { artifact, kind };
	try {
		const elsewhere = answerElsewhere(place, about, clock);
		if (elsewhere !== null) return elsewhere;
	} catch (error) {
		return { note: `cannot tell whose answer counts: ${error.message}` };
	}
	return ownAnswer(place, about, clock);
};

/** Whether `last` answers only decisions of `odin run` (their header is their id,
    src/run-decision.ts) and was not given to it yet: what it is about is then unknown. */
const isUngiven = ({ decision, questions }) =>
	decision === undefined &&
	questions.length > 0 &&
	questions.every(({ header }) => /^[0-9a-f]{8}\.d$/.test(header ?? ""));

/** The worktree's own fresh answer, unless it was given to another decision. */
const ownAnswer = (place, about, clock) => {
	const read = readLastAnswer(join(place.gitDir, "odin", "last-answer.json"));
	if (read.problem) return { note: read.problem };
	if (read.none || !isFreshHere(read.last, place.worktree, clock))
		return {
			note: `no human answer in the last ${clock.windowMs / 60_000} min in this worktree`,
		};
	if (isUngiven(read.last))
		return {
			note: "the last human answer in this worktree is to a decision of odin run: give it with odin run --answer-to first",
		};
	return read.last.decision === undefined || isAbout(read.last, about)
		? read
		: {
				note: "the last human answer in this worktree was to another decision",
			};
};

/** Where the approval (or with `kind` "accept" the acceptance, acceptance.mjs) of
    `artifact` came from: `{ provenance: { asked_at, session_id, questions }, note: null,
    question_at }` from the latest human answer of its worktree
    (`<git-dir>/odin/last-answer.json`, which the cycle hook writes and this keeps), when
    that answer is from this worktree and at most `windowMs` old (5 s ahead allowed) and
    to no other decision (answerFor); else `{ provenance: null, note }` with why. Never
    throws. `options` sets `now` (ms) and `windowMs` for tests. */
export const provenanceFor = (artifact, root, options = {}) => {
	const {
		kind = "approve",
		now = Date.now(),
		windowMs = ANSWER_WINDOW_MS,
	} = options;
	const { last, note } = answerFor(artifact, root, { kind, now, windowMs });
	if (last === undefined) return { provenance: null, note };
	const { at, session_id = null, questions, question_at } = last;
	return {
		provenance: { asked_at: at, session_id, questions },
		note: null,
		question_at,
	};
};

/** The `recorded_at` of a new record beside `records`: now, or 1 ms after the newest
    existing one when that is not earlier (a clock step back, or two records within one
    ms). */
export const nextRecordedAt = (records) => {
	const times = records.map((r) => r.at).filter((at) => at !== undefined);
	return new Date(Math.max(Date.now(), ...times.map((at) => at + 1)));
};

/** Record the developer's approval of `artifact`: `{ decision: "recorded", copy,
    contentHash, provenance, provenanceNote }` or `{ decision: "invalid", errors }`;
    throws on a broken call. The sidecar keeps `provenance` (provenanceFor), with
    `provenance_note` when it is null. `clock` sets `now` (ms) and `windowMs` for
    tests. */
export const recordApproval = (
	artifact,
	slices = [],
	root = process.cwd(),
	clock = {},
) => {
	const dir = approvedCopyDir(artifact);
	if (!dir) throw new Error(`not under .odin/artifacts/: ${artifact}`);
	const at = nextRecordedAt(datedCopies(artifact));
	const { errors, hash } = validateAndStamp(artifact, root, {
		finalizing: true,
		slices,
	});
	if (errors) return { decision: "invalid", errors };
	const { provenance, note } = provenanceFor(artifact, root, clock);
	mkdirSync(dir, { recursive: true });
	const copy = join(dir, `approved-${hash}.md`);
	copyFileSync(artifact, copy);
	const recorded = {
		content_hash: hash,
		file_sha256: fileSha256(copy),
		recorded_at: at.toISOString(),
		provenance,
		...(provenance === null ? { provenance_note: note } : {}),
	};
	writeFileSync(sidecarOf(copy), `${JSON.stringify(recorded, null, 2)}\n`);
	return {
		decision: "recorded",
		copy,
		contentHash: hash,
		provenance,
		provenanceNote: note,
	};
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
