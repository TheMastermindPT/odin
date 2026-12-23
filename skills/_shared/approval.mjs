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
//   `approved-<content_hash>.md` in the artifact's evidence folder (approval-copies.mjs
//   approvedCopyDir: `.odin/evidence/<stem>/`, or for a file of a feature folder
//   `.odin/evidence/features/<slug>/<path without .md>/`), with its sidecar
//   `approved-<content_hash>.json` (`content_hash`, `file_sha256`, `recorded_at`,
//   `provenance`). `recorded_at` is never earlier than 1 ms after the newest existing
//   copy's, so two quick records never tie. `provenance` (W3c P3) is `{ asked_at,
//   session_id, questions }` from `<git-dir>/odin/last-answer.json`, the latest human
//   answer the cycle hook kept (option labels and question hashes only), when it is from
//   this worktree and at most 15 min old (answerFor: with several features at work
//   through `odin run`, only one that is about this artifact). An answer given through
//   `odin run` about another text of the artifact, or not given to it yet, records nothing:
//   `approval: ask` (exit 1) with why (answer-scope.mjs). Else `provenance: null` with
//   `provenance_note` saying why (none fresh here, the file unreadable, outside git, git
//   refusing the caller's worktree).
//   inspectApproval says `provenance: recorded | none | legacy` (a sidecar from before). Prints `approval: recorded`, `content_hash:` and `copy:`
//   (exit 0), or `approval: invalid` with `error:` lines (exit 1).
// A broken call (usage, unreadable artifact, git failing, a tampered copy) prints
// `approval: broken: <detail>` on stderr and exits 2, never a verdict.
//
// Whether a document still matches its approval is approval-match.mjs's answer
// (inspectApproval); check adds the validation and the stamp to it.
//
// Importable: checkApproval, inspectApproval (approval-match.mjs's, read-only),
// recordApproval, approvalFile (structured results; they throw on a broken call), the
// human-answer rule `odin decide` shares (src/decide.ts): approvalPlaceOf,
// readLastAnswer, isFreshHere, ANSWER_WINDOW_MS, CLOCK_AHEAD_MS, and the record rules
// acceptance.mjs shares: nextRecordedAt, provenanceFor, provenanceOf, isProvenance.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
	askedText,
	newerProblem,
	outdatedReason,
	rawProblem,
} from "./answer-scope.mjs";
import { approvedCopyDir, artifactHome } from "./approval-copies.mjs";
import {
	datedCopies,
	fileSha256,
	inspectApproval,
	sidecarOf,
} from "./approval-match.mjs";
import { cycleShardId } from "./cycles.mjs";
import { isStepChoice } from "./interrupted-choice.mjs";
import { isMain } from "./is-main.mjs";
import { foundPath } from "./main-checkout.mjs";
import { realArg, realPosix, useRealCwd } from "./real-path.mjs";
import { stampArtifact, validateArtifact } from "./validate-artifact.mjs";
import { listWorktrees } from "./worktrees.mjs";

export { inspectApproval };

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

/** Does `artifact` keep its approval? `{ decision: "keep", copy, contentHash }`,
    `{ decision: "ask", reason, changes }` or `{ decision: "invalid", errors }`; throws
    on a broken call. A relative `parent:` resolves from the folder holding `artifact`'s
    `.odin/`, falling back to `root` outside `.odin/artifacts/`. */
export const checkApproval = (artifact, root = process.cwd()) => {
	const seen = inspectApproval(artifact);
	if (seen.state === "unknown") return ask(seen.reason);
	if (seen.state === "none")
		return ask("no approved copy yet (first approval)");
	if (seen.state === "reopens")
		return ask(
			`changes beyond the append-only rule since ${seen.copy}`,
			seen.changes,
		);
	const { errors, hash } = validateAndStamp(artifact, root, {});
	if (errors) return { decision: "invalid", errors };
	return { decision: "keep", copy: seen.copy, contentHash: hash };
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
    of `artifact`. An approval is of the contracts it names; one kept by an older odin
    names none and may be of any of the feature. */
const isAbout = ({ decision }, { artifact, kind }) => {
	if (decision?.grants !== kind) return false;
	if (decision.feature !== featureOf(artifact)) return false;
	const { contracts, file } = decision;
	if (kind === "approve")
		return (
			contracts === undefined || askedText(contracts, artifact) !== undefined
		);
	return file === null || sameWorktree(file, realPosix(artifact));
};

/** The linked worktrees of the repository where an `odin run` was: each its path and the
    text of its log (src/run-log.ts), null when the run stopped before it did a step. */
const runsIn = ({ commonDir, worktree }) => {
	const folder = join(commonDir, "odin", "run");
	if (!existsSync(folder)) return [];
	return listWorktrees(worktree)
		.slice(1)
		.map(({ path }) => ({ path, own: join(folder, cycleShardId(path)) }))
		.filter(({ path, own }) => existsSync(path) && existsSync(own))
		.map(({ path, own }) => {
			const log = join(own, "steps.jsonl");
			return { path, log: existsSync(log) ? readFileSync(log, "utf-8") : null };
		});
};

/** The answer kept for `about.artifact` in one of the worktrees where an `odin run` was,
    the latest that `clock` lets count, or undefined. */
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

/** `note`, and with `last`, an answer that is too old to count, when it was given and the
    way on. */
const withLate = (note, last) =>
	last === undefined
		? note
		: `${note}; the last one was given at ${last.at}, too long ago to count: ask the developer again, then record it again`;

/** The same clock, for an answer of any age: only to say when it was given. */
const anyAge = (clock) => ({ ...clock, windowMs: Number.POSITIVE_INFINITY });

const noAnswerNote = ({ windowMs }) =>
	`no human answer in the last ${windowMs / 60_000} min in this worktree`;

/** For a call from the main checkout: `{ last }` kept for the artifact in its feature's
    worktree, `{ note }` when the main checkout's own last answer may be about another of
    the features that `odin run` moves, or `{ late }` when that one counts as always, with
    the answer kept for the artifact that is too old to count, if any. */
const answerElsewhere = (place, about, clock) => {
	if (realPosix(place.gitDir) !== place.commonDir) return {};
	const runs = runsIn(place);
	const last = keptIn(runs, about, clock);
	if (last !== undefined) return { last };
	const late = keptIn(runs, about, anyAge(clock));
	const feature = featureOf(about.artifact);
	const logs = runs.flatMap(({ log }) => (log === null ? [] : [log]));
	const isItsLog = (log) => log.includes(`"label":"${feature} `);
	if (logs.length < 2 || !logs.some(isItsLog)) return { late };
	return {
		note:
			late === undefined
				? `several features run here, and no answer is kept for ${feature}: give it with odin run --answer-to first`
				: withLate(noAnswerNote(clock), late),
	};
};

/** `{ last }` when the kept answer `last` is to what is recorded now, else `{ note,
    isRefused }` (answer-scope.mjs). */
const inScope = (last, about) => {
	const note = outdatedReason(last.decision, about);
	return note === null ? { last } : { note, isRefused: true };
};

/** The human answer behind what is recorded about `about.artifact`: `{ last }`, or
    `{ note }` with why there is none, and `isRefused` when there is one that is not to
    what is recorded now, so that nothing may be recorded on it. */
const answerFor = (about, root, clock) => {
	const place = approvalPlaceOf(about.artifact, root);
	if (place.outside) return { note: "outside git repository" };
	if (place.problem) return { note: place.problem };
	let elsewhere;
	try {
		elsewhere = answerElsewhere(place, about, clock);
	} catch (error) {
		return { note: `cannot tell whose answer counts: ${error.message}` };
	}
	const { last, note, late } = elsewhere;
	if (note !== undefined) return { note };
	if (last === undefined) return ownAnswer(place, about, { clock, late });
	const own = readLastAnswer(join(place.gitDir, "odin", "last-answer.json"));
	return own.problem
		? { note: own.problem, isRefused: true }
		: keptBeside(last, own.last, about);
};

/** What the kept answer `kept` proves beside `other`, the last one of the window, if any:
    a newer no, or a newer answer to the same decision, comes first (answer-scope.mjs). */
const keptBeside = (kept, other, about) => {
	const isNewer = Date.parse(other?.at) > Date.parse(kept.at);
	const problem = isNewer ? newerProblem(other, kept.decision.id) : null;
	return problem ?? inScope(kept, about);
};

/** Whether all that `questions` answers is how a step of `odin run` goes on. */
const isOnlyRunChoice = ({ questions }) => {
	const answered = questions.filter(({ answer }) => (answer ?? null) !== null);
	return (
		answered.length > 0 && answered.every(({ answer }) => isStepChoice(answer))
	);
};

/** Why the worktree's own last answer `last` is none that counts: `late` is one kept for
    the artifact elsewhere. */
const noFreshNote = (place, last, { clock, late }) => {
	const isOwn =
		last !== undefined && isFreshHere(last, place.worktree, anyAge(clock));
	return withLate(noAnswerNote(clock), late ?? (isOwn ? last : undefined));
};

/** The worktree's own fresh answer, unless it was given to another decision. The kept one
    that it took the place of (kept-answer.mjs) comes first when it is about this. */
const ownAnswer = (place, about, { clock, late }) => {
	const read = readLastAnswer(join(place.gitDir, "odin", "last-answer.json"));
	if (read.problem) return { note: read.problem };
	if (read.none || !isFreshHere(read.last, place.worktree, clock))
		return { note: noFreshNote(place, read.last, { clock, late }) };
	const { last } = read;
	const { before } = last;
	const isKept =
		isLastAnswer(before) &&
		isFreshHere(before, place.worktree, clock) &&
		isAbout(before, about);
	return isKept ? keptBeside(before, last, about) : lastAlone(last, about);
};

/** What the fresh answer `last` proves by itself. */
const lastAlone = (last, about) => {
	if (isOnlyRunChoice(last))
		return {
			note: "the last human answer in this worktree only says how a step of odin run goes on",
		};
	if (last.decision === undefined) return rawProblem(last) ?? { last };
	return isAbout(last, about)
		? inScope(last, about)
		: {
				note: "the last human answer in this worktree was to another decision",
			};
};

/** Where the approval (or with `kind` "accept" the acceptance, acceptance.mjs) of
    `artifact` came from: `{ provenance: { asked_at, session_id, questions }, note: null,
    question_at }` from the latest human answer of its worktree
    (`<git-dir>/odin/last-answer.json`, which the cycle hook writes and this keeps), when
    that answer is from this worktree and at most `windowMs` old (5 s ahead allowed) and
    to no other decision (answerFor); else `{ provenance: null, note }` with why, and
    `isRefused` when nothing may be recorded until the developer is asked again. For an
    acceptance `isIn(commits)` says whether one of `commits` holds the accepted one
    (answer-scope.mjs); without it none does. `options` sets `now` (ms) and `windowMs` for
    tests. */
export const provenanceFor = (artifact, root, options = {}) => {
	const {
		kind = "approve",
		now = Date.now(),
		windowMs = ANSWER_WINDOW_MS,
		isIn = () => false,
	} = options;
	const about = { artifact, kind, isIn };
	const found = answerFor(about, root, { now, windowMs });
	if (found.last !== undefined) return provenanceOf(found.last);
	const { note, isRefused } = found;
	return { provenance: null, note, ...(isRefused ? { isRefused } : {}) };
};

/** What provenanceFor gives for the human answer `last`. */
export const provenanceOf = ({
	at,
	session_id = null,
	questions,
	question_at,
}) => ({
	provenance: { asked_at: at, session_id, questions },
	note: null,
	question_at,
});

/** The `recorded_at` of a new record beside `records`: now, or 1 ms after the newest
    existing one when that is not earlier (a clock step back, or two records within one
    ms). */
export const nextRecordedAt = (records) => {
	const times = records.map((r) => r.at).filter((at) => at !== undefined);
	return new Date(Math.max(Date.now(), ...times.map((at) => at + 1)));
};

/** Record the developer's approval of `artifact`: `{ decision: "recorded", copy,
    contentHash, provenance, provenanceNote }`, `{ decision: "invalid", errors }`, or
    `{ decision: "ask", reason, changes }`, with nothing written, when the developer's
    answer was to another text of it (answer-scope.mjs); throws on a broken call. The
    sidecar keeps `provenance` (provenanceFor), with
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
	const origin = provenanceFor(artifact, root, clock);
	const { provenance, note } = origin;
	if (origin.isRefused) return ask(note);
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

/** `file` made absolute on `cwd`, a `.odin/` file that is only in the main checkout found
    there (main-checkout.mjs foundPath); throws unless it is a readable file. */
export const approvalFile = (file, cwd = process.cwd()) => {
	const artifact = realArg(foundPath(file, cwd), cwd);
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
