// approval.mjs — the one call per approval step (candidate-workflow.md **Intent And
// Brief**). Agents never compute hashes or copy approved files by hand, and the developer
// is asked only when the append-only rule says the approval no longer holds.
//
// CLI, run only as the entry point:
//   node approval.mjs check  <artifact.md> [--slice <id>]...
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
//   - `approval: invalid` (exit 1): the artifact fails validation; one `error:` line each.
//     Where the answer would be `ask`, that is the validation `record` runs with the same
//     `--slice` options, so nobody is asked for what would then be refused. Where the
//     approval holds, a fault in a Test Contract is only a warning.
//   Both commands add one `warning:` line per warning of the validator.
// record: after the developer approved, runs validate-artifact --finalizing (with the
//   `--slice` options given), stamps `content_hash`, and saves the exact file as
//   `approved-<content_hash>.md` in the artifact's evidence folder (approval-copies.mjs
//   approvedCopyDir: `.odin/evidence/<stem>/`, or for a file of a feature folder
//   `.odin/evidence/features/<slug>/<path without .md>/`), with its sidecar
//   `approved-<content_hash>.json` (`content_hash`, `file_sha256`, `recorded_at`,
//   `provenance`). `recorded_at` is never earlier than 1 ms after the newest existing
//   copy's, so two quick records never tie. `provenance` (W3c P3) is `{ asked_at,
//   session_id, questions }` from `<git-dir>/odin/last-answer.json`, the latest human
//   answer the cycle hook kept (option labels and question hashes only), when it is at most
//   15 min old and the newest that is about this artifact, or else this worktree's own
//   (judgeAnswers). When that newest one is a no, was given through `odin run` about
//   another text, or was not given to it yet, nothing is recorded:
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
// acceptance.mjs shares: nextRecordedAt, provenanceFor, provenanceOf, isProvenance; and
// judgeAnswers, for its tests.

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
	isNoToThis,
	isRequestForChanges,
	isYes,
	keptNote,
	otherNote,
	rawNote,
} from "./answer-scope.mjs";
import { approvedCopyDir } from "./approval-copies.mjs";
import {
	datedCopies,
	fileSha256,
	inspectApproval,
	sidecarOf,
} from "./approval-match.mjs";
import { cycleShardId } from "./cycles.mjs";
import { isMain } from "./is-main.mjs";
import { chainOf } from "./kept-answer.mjs";
import { foundPath } from "./main-checkout.mjs";
import { isNightSession } from "./night-own.mjs";
import { realArg, realPosix, useRealCwd } from "./real-path.mjs";
import {
	contractWarnings,
	parentRootsOf,
	stampArtifact,
	validateArtifact,
} from "./validate-artifact.mjs";
import { listWorktrees } from "./worktrees.mjs";

export { inspectApproval };

/** The validator's `{ errors, warnings }`, without the old hash, which a stamp is about to
    change. A relative `parent:` is looked for where the validator looks (parentRootsOf). */
const validated = (artifact, root, options) => {
	const roots = parentRootsOf(resolve(root, artifact), root);
	return validateArtifact(artifact, roots, { verifyHash: false, ...options });
};

const ask = (reason, changes = [], warnings = []) => ({
	decision: "ask",
	reason,
	changes,
	warnings,
});

const invalid = ({ errors, warnings }) => ({
	decision: "invalid",
	errors,
	warnings,
});

/** What to ask the developer for `seen` (inspectApproval's result): `[reason, changes]`,
    or null when the approval holds. */
const questionFor = (seen) => {
	if (seen.state === "unknown") return [seen.reason];
	if (seen.state === "none") return ["no approved copy yet (first approval)"];
	if (seen.state === "reopens")
		return [
			`changes beyond the append-only rule since ${seen.copy}`,
			seen.changes,
		];
	return null;
};

/** Does `artifact` keep its approval? `{ decision: "keep", copy, contentHash }`,
    `{ decision: "ask", reason, changes }` or `{ decision: "invalid", errors }`, each with
    `warnings`; throws on a broken call. Before an `ask` the artifact is validated as
    recordApproval does with the same `slices`, so the developer is never asked for what
    would then be refused. A relative `parent:` resolves from the folder holding
    `artifact`'s `.odin/`, falling back to `root` outside `.odin/artifacts/`. */
export const checkApproval = (artifact, root = process.cwd(), slices = []) => {
	const seen = inspectApproval(artifact);
	const question = questionFor(seen);
	const found = validated(
		artifact,
		root,
		question ? { finalizing: true, slices } : {},
	);
	if (found.errors.length) return invalid(found);
	if (question) return ask(question[0], question[1], found.warnings);
	return {
		decision: "keep",
		copy: seen.copy,
		contentHash: stampArtifact(artifact),
		warnings: contractWarnings(artifact),
	};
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

// ---- whose answer counts ----
// One window in the main checkout may ask about several features, and an answer that
// src/run-decision.ts kept is in the worktree of its feature. So every answer that may
// matter is gathered first, whatever the checkout of the call, and judged in one place:
// a decision proves only what it was asked about, and the newest answer that is about what
// is to be recorded wins, also when it is a no.

const FEATURE_OF = /\/\.odin\/artifacts\/features\/([^/]+)\//;

const featureOf = (artifact) =>
	FEATURE_OF.exec(realPosix(artifact))?.[1] ?? null;

const textAt = (file) => (existsSync(file) ? readFileSync(file, "utf-8") : "");

/** The linked worktrees of the repository where an `odin run` was: whether it did a step
    (src/run-log.ts), and whether it moved `feature` there, by its log or the mark of its
    start (src/run-overlap.ts). */
const runsIn = ({ commonDir, worktree }, feature) => {
	const folder = join(commonDir, "odin", "run");
	if (!existsSync(folder)) return [];
	return listWorktrees(worktree)
		.slice(1)
		.map(({ path }) => ({ path, own: join(folder, cycleShardId(path)) }))
		.filter(({ path, own }) => existsSync(path) && existsSync(own))
		.map(({ path, own }) => {
			const log = textAt(join(own, "steps.jsonl"));
			const started = textAt(join(own, "overlap-started.json"));
			const isNear =
				[" ", '"'].some((end) => log.includes(`"label":"${feature}${end}`)) ||
				started.includes(`"feature":"${feature}"`);
			return { path, hasLog: log !== "", isNear };
		});
};

/** The answers of one checkout: its last one and the kept decisions that this carries
    (kept-answer.mjs), or the one `problem` why they cannot be read. */
const answersAt = ({ gitDir, problem, ...from }) => {
	const read =
		gitDir === undefined
			? { problem: problem ?? `${from.worktree} is no git repository` }
			: readLastAnswer(join(gitDir, "odin", "last-answer.json"));
	if (read.problem) return [{ ...from, problem: read.problem }];
	return chainOf(read.last)
		.filter(isLastAnswer)
		.map((last) => ({ ...from, last }));
};

/** The main checkout for a call from the linked `worktree`; none in a bare repository. A no
    given there counts, a session's yes does not: it may be about any work. */
const mainOf = ({ commonDir, worktree }) =>
	listWorktrees(worktree)
		.slice(0, 1)
		.filter(({ bare }) => !bare)
		.map(({ path }) => ({
			gitDir: commonDir,
			worktree: realPosix(path),
			isNear: true,
		}));

/** Every human answer that may matter for `feature` in a call from `place`: those of that
    checkout (`isHere`), of the main one, and of each linked worktree where an `odin run`
    was. All but those where another feature runs are `isNear`. `isOwn`: a session's own yes
    counts, only in the calling checkout, and in the main one only while no second feature
    has an `odin run`: it names nothing, so elsewhere it may be to another slice or feature.
    `isShared`: the call is from the main checkout, whose window may ask about any of
    several features. */
const gatherAnswers = (place, feature) => {
	const runs = runsIn(place, feature);
	const { gitDir, commonDir, worktree } = place;
	const isMainHere = realPosix(gitDir) === commonDir;
	const isShared =
		isMainHere &&
		runs.filter(({ hasLog }) => hasLog).length > 1 &&
		runs.some(({ isNear }) => isNear);
	const others = runs
		.map(({ path, isNear }) => ({ path, worktree: realPosix(path), isNear }))
		.filter((run) => !sameWorktree(run.worktree, worktree))
		.map(({ path, ...from }) => ({ ...gitPlaceOf(path), ...from }));
	const isOwn = !isMainHere || runs.length < 2;
	const answers = [
		{ gitDir, worktree, isHere: true, isNear: true, isOwn },
		...(isMainHere ? [] : mainOf(place)),
		...others,
	].flatMap(answersAt);
	return { answers, isShared };
};

/** Whether the kept `last` is to the approval or the acceptance (`kind`) of `artifact`,
    be it a yes or not. An approval is of the contracts it names; one kept by an older odin
    may name none, and is then of any of the feature. */
const isKeptFor = ({ decision, ...last }, { artifact, kind }) => {
	const { asks, grants, feature, contracts, file } = decision;
	const asked = asks ?? grants ?? (isRequestForChanges(last) ? kind : null);
	if (asked !== kind || feature !== featureOf(artifact)) return false;
	return kind === "approve"
		? contracts === undefined || askedText(contracts, artifact) !== undefined
		: file === null || sameWorktree(file, realPosix(artifact));
};

/** Whether an answer that nothing kept is about it: given near, one to a decision or a no;
    given in the calling checkout, the yes to a session's own question, unless only a kept
    one counts. */
const isRawFor = ({ last, isNear, isOwn = false }, { kind, onlyKept }) =>
	(isNear && rawNote(last) !== null) ||
	(isOwn && !onlyKept && isYes(last, kind));

/** The newest answer of `answers` that `clock` lets count and that is about what is to be
    recorded, or undefined: one kept for it, or one that nothing kept (isRawFor). Of two at
    one time the kept one, which was moved from the window. A session's yes gives way to the
    last kept answer when that is a no to just this (isNoToThis). */
const newestAbout = (answers, about, clock) => {
	const found = answers
		.filter(
			(one) =>
				one.last !== undefined &&
				isFreshHere(one.last, one.worktree, clock) &&
				(one.last.decision === undefined
					? isRawFor(one, about)
					: isKeptFor(one.last, about)),
		)
		.map(({ last }) => last)
		.sort(
			(a, b) =>
				Date.parse(b.at) - Date.parse(a.at) ||
				Number(a.decision === undefined) - Number(b.decision === undefined),
		);
	const [newest] = found;
	const kept = found.find(({ decision }) => decision !== undefined);
	const isOwnYes = newest !== kept && rawNote(newest) === null;
	return isOwnYes && kept !== undefined && isNoToThis(kept, about)
		? kept
		: newest;
};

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

/** `{ last }` when `note` is null, else why nothing may be recorded on it. */
const verdictOf = (last, note) =>
	note === null ? { last } : { note, isRefused: true };

/** What the calling checkout's own last answer proves when none is about what is to be
    recorded: a session asks its own question right before it records the answer. */
const judgeOwn = ({ answers, isShared }, about, clock) => {
	const late = newestAbout(answers, about, anyAge(clock));
	if (isShared && late === undefined)
		return {
			note: `several features run here, and no answer is kept for ${featureOf(about.artifact)}: give it with odin run --answer-to first`,
		};
	const [here] = answers.filter(({ isHere }) => isHere);
	const isWithin = (time) =>
		here !== undefined && isFreshHere(here.last, here.worktree, time);
	if (isShared || !isWithin(clock)) {
		const own = isWithin(anyAge(clock)) ? here.last : undefined;
		return { note: withLate(noAnswerNote(clock), late ?? own) };
	}
	const note = otherNote(here.last);
	return note === null ? { last: here.last } : { note };
};

/** The human answer behind what is to be recorded, the approval or the acceptance
    (`about.kind`) of `about.artifact`, among the gathered ones: the newest that is about
    it decides. `{ last }`, or `{ note }` with why there is none, and `isRefused` when
    nothing may be recorded until the developer is asked again. An answer near that cannot
    be read may be a newer no, so then none is a proof. */
export const judgeAnswers = (gathered, about, clock) => {
	const { answers } = gathered;
	const found = newestAbout(answers, about, clock);
	const broken = answers.find((one) => one.isNear && one.problem !== undefined);
	if (broken !== undefined)
		return found === undefined
			? { note: broken.problem }
			: verdictOf(found, broken.problem);
	if (found === undefined) return judgeOwn(gathered, about, clock);
	return verdictOf(
		found,
		found.decision === undefined ? rawNote(found) : keptNote(found, about),
	);
};

/** judgeAnswers for a call from `root`. */
const answerFor = (about, root, clock) => {
	const place = approvalPlaceOf(about.artifact, root);
	if (place.outside) return { note: "outside git repository" };
	if (place.problem) return { note: place.problem };
	let gathered;
	try {
		gathered = gatherAnswers(place, featureOf(about.artifact));
	} catch (error) {
		return { note: `cannot tell whose answer counts: ${error.message}` };
	}
	return judgeAnswers(gathered, about, clock);
};

const NOT_KEPT =
	"the night is on, and only an answer of the developer that odin run kept for this very file counts: nothing was recorded. End your turn; odin run asks them in the morning";

/** What judgeAnswers `found`, where only a kept yes that names the file counts. A kept
    approval names its contracts; a kept acceptance may be of the whole feature. */
const keptOnly = (found, { kind }) => {
	if (found.isRefused) return found;
	const decision = found.last?.decision;
	const isIt = decision !== undefined && (kind === "approve" || decision.file);
	return isIt ? found : { note: NOT_KEPT, isRefused: true };
};

/** Where the approval (or with `kind` "accept" the acceptance, acceptance.mjs) of
    `artifact` came from: `{ provenance: { asked_at, session_id, questions }, note: null,
    question_at }` from the human answer that counts for it (judgeAnswers), at most
    `windowMs` old (5 s ahead allowed), which the cycle hook wrote in
    `<git-dir>/odin/last-answer.json`; else `{ provenance: null, note }` with why, and
    `isRefused` when nothing may be recorded until the developer is asked again. For an
    acceptance `isIn(commits)` says whether one of `commits` holds the accepted one
    (answer-scope.mjs); without it none does. In a session of the night nothing may be
    recorded unless that answer is one that `odin run` kept for just this file
    (night-own.mjs).
    `options` sets `now` (ms) and `windowMs` for tests. */
export const provenanceFor = (artifact, root, options = {}) => {
	const {
		kind = "approve",
		now = Date.now(),
		windowMs = ANSWER_WINDOW_MS,
		isIn = () => false,
	} = options;
	const onlyKept = isNightSession(artifact, root);
	const about = { artifact, kind, isIn, onlyKept };
	const judged = answerFor(about, root, { now, windowMs });
	const found = onlyKept ? keptOnly(judged, about) : judged;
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
    answer was to another text of it (answer-scope.mjs), each with the validator's
    `warnings`; throws on a broken call. The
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
	const found = validated(artifact, root, { finalizing: true, slices });
	if (found.errors.length) return invalid(found);
	const hash = stampArtifact(artifact);
	// Read again after the stamp, which may add a line above the ones they name, and before
	// the copy is saved: nothing may fail once the approval is on record.
	const warnings = contractWarnings(artifact);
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
		warnings,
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
		...result.warnings.map((w) => `warning: ${w}`),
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
	"usage: approval.mjs check|record <artifact.md> [--slice <id>]...";

/** The result for one call; throws on a broken call. */
const run = ([command, file, ...rest]) => {
	if (!["check", "record"].includes(command) || !file) throw new Error(USAGE);
	const artifact = approvalFile(file);
	const slices = slicesOf(rest);
	return command === "check"
		? checkApproval(artifact, process.cwd(), slices)
		: recordApproval(artifact, slices);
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
