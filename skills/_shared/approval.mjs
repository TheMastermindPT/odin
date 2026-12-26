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
//   session_id, questions }` from a `<git-dir>/odin/last-answer.json`, the human answers
//   the cycle hook kept (option labels and question hashes only) in this worktree, the main
//   checkout and the other worktrees: the newest that is about just this artifact, at most
//   15 min old (judgeAnswers). When there is none, when it is a no, was given through
//   `odin run` about another text, or was not given to it yet, or when an answer near cannot
//   be read, nothing is recorded: `approval: ask` (exit 1) with why (answer-scope.mjs), and
//   without any answer one `question:` line, the question to ask as JSON
//   (bound-question.mjs). `check` prints it too where it says `ask`. Only outside git, where
//   no hook keeps an answer, is an approval recorded without one: `provenance: null` with
//   `provenance_note`. Older sidecars have that too, and stay valid.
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
	readdirSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
	askedText,
	isRequestForChanges,
	keptNote,
	noNote,
	rawNote,
	saidOf,
} from "./answer-scope.mjs";
import { approvedCopyDir } from "./approval-copies.mjs";
import {
	datedCopies,
	fileSha256,
	inspectApproval,
	sidecarOf,
} from "./approval-match.mjs";
import { approveQuestions } from "./bound-question.mjs";
import { cycleShardId } from "./cycles.mjs";
import { isMain } from "./is-main.mjs";
import { ANSWER_WINDOW_MS, chainOf } from "./kept-answer.mjs";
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

export { ANSWER_WINDOW_MS, inspectApproval };

/** The validator's `{ errors, warnings }`, without the old hash, which a stamp is about to
    change. A relative `parent:` is looked for where the validator looks (parentRootsOf). */
const validated = (artifact, root, options) => {
	const roots = parentRootsOf(resolve(root, artifact), root);
	return validateArtifact(artifact, roots, { verifyHash: false, ...options });
};

/** `question`: what to ask the developer, as Odin writes it, or null for nothing. */
const ask = ({ reason, changes = [], warnings, question = null }) => ({
	decision: "ask",
	reason,
	changes,
	warnings,
	question,
});

/** The question for the approval of `artifact`, with `isBuild` for its build too. */
const approveQuestion = (artifact, isBuild = false) =>
	approveQuestions(artifact)[isBuild ? 1 : 0].question;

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
    `{ decision: "ask", reason, changes, question }` or `{ decision: "invalid", errors }`,
    each with `warnings`; throws on a broken call. With `isBuild` the question asks for the
    build too. Before an `ask` the artifact is validated as
    recordApproval does with the same `slices`, so the developer is never asked for what
    would then be refused. A relative `parent:` resolves from the folder holding
    `artifact`'s `.odin/`, falling back to `root` outside `.odin/artifacts/`. */
export const checkApproval = (
	artifact,
	root = process.cwd(),
	slices = [],
	{ isBuild } = {},
) => {
	const seen = inspectApproval(artifact);
	const why = questionFor(seen);
	const found = validated(
		artifact,
		root,
		why ? { finalizing: true, slices } : {},
	);
	const { warnings } = found;
	if (found.errors.length) return invalid(found);
	if (why) {
		const [reason, changes] = why;
		const question = approveQuestion(artifact, isBuild);
		return ask({ reason, changes, warnings, question });
	}
	return {
		decision: "keep",
		copy: seen.copy,
		contentHash: stampArtifact(artifact),
		warnings: contractWarnings(artifact),
	};
};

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

/** True when `mark` is what bound-question.mjs keeps of one question. */
const isMark = (mark) =>
	mark === null ||
	(isPlainObject(mark) &&
		(mark.names === undefined ||
			[mark.names, mark.commits, mark.asks].every(
				(list) =>
					Array.isArray(list) && list.every((one) => typeof one === "string"),
			)));

/** True when `last` has the shape the cycle hook writes. */
const isLastAnswer = (last) =>
	isPlainObject(last) &&
	isTextOrNull(last.worktree) &&
	!Number.isNaN(Date.parse(last.at)) &&
	isTextOrNull(last.session_id ?? null) &&
	Array.isArray(last.questions) &&
	last.questions.every(isAnswerRecord) &&
	(last.marks === undefined ||
		(Array.isArray(last.marks) && last.marks.every(isMark)));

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

/** Whether an `odin run` moved `feature` in the linked worktree at `path`, by its log
    (src/run-log.ts) or the mark of its start (src/run-overlap.ts). */
const isRunIn = (commonDir, path, feature) => {
	const own = join(commonDir, "odin", "run", cycleShardId(path));
	const log = textAt(join(own, "steps.jsonl"));
	return (
		[" ", '"'].some((end) => log.includes(`"label":"${feature}${end}`)) ||
		textAt(join(own, "overlap-started.json")).includes(`"feature":"${feature}"`)
	);
};

/** The linked worktrees of the repository that are still there, with their git folders. */
const linkedOf = (commonDir, feature) => {
	const folder = join(commonDir, "worktrees");
	if (!existsSync(folder)) return [];
	return readdirSync(folder)
		.map((name) => join(folder, name))
		.map((gitDir) => ({ gitDir, link: textAt(join(gitDir, "gitdir")).trim() }))
		.filter(({ link }) => link !== "")
		.map(({ gitDir, link }) => ({
			gitDir,
			path: dirname(resolve(gitDir, link)),
		}))
		.filter(({ path }) => existsSync(path))
		.map(({ gitDir, path }) => ({ gitDir, worktree: realPosix(path) }))
		.map((at) => ({ ...at, isNear: isRunIn(commonDir, at.worktree, feature) }));
};

/** The answers of one checkout: its last one and those that this carries
    (kept-answer.mjs), or the one `problem` why they cannot be read. */
const answersAt = ({ gitDir, ...from }) => {
	const read = readLastAnswer(join(gitDir, "odin", "last-answer.json"));
	if (read.problem) return [{ ...from, problem: read.problem }];
	return chainOf(read.last)
		.filter(isLastAnswer)
		.map((last) => ({ ...from, last }));
};

/** The main checkout for a call from the linked `worktree`; none in a bare repository. */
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
    checkout, of the main one, and of each other linked worktree. Of those last only where an
    `odin run` moved the feature are they `isNear`: a no that names nothing, and a file that
    cannot be read, say something of the feature only when they are near. */
const gatherAnswers = (place, feature) => {
	const { gitDir, commonDir, worktree } = place;
	const isMainHere = realPosix(gitDir) === commonDir;
	return [
		{ gitDir, worktree, isNear: true },
		...(isMainHere ? [] : mainOf(place)),
		...linkedOf(commonDir, feature).filter(
			(linked) => !sameWorktree(linked.worktree, worktree),
		),
	].flatMap(answersAt);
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

/** Whether an answer that nothing kept is about it: its question named just this, wherever it
    was given, and since the contract was approved (`since`, for an acceptance); or, given
    near, it is to a decision of `odin run`, or a no that names nothing. */
const isRawFor = ({ last, isNear }, about) =>
	(isNear && rawNote(last) !== null) ||
	(saidOf(last, about) !== null && !(Date.parse(last.at) < about.since));

/** The newest answer of `answers` that `clock` lets count and that is about what is to be
    recorded, or undefined: one kept for it, or one that nothing kept (isRawFor). Of two at
    one time the kept one, which was moved from the window, and else a no. */
const newestAbout = (answers, about, clock) => {
	const rank = (last) => {
		if (last.decision !== undefined) return 0;
		return saidOf(last, about) === "yes" ? 2 : 1;
	};
	const [newest] = answers
		.filter(
			(one) =>
				one.last !== undefined &&
				isFreshHere(one.last, one.worktree, clock) &&
				(one.last.decision === undefined
					? isRawFor(one, about)
					: isKeptFor(one.last, about)),
		)
		.map(({ last }) => last)
		.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || rank(a) - rank(b));
	return newest;
};

const refusedFor = (note) => ({ note, isRefused: true });

/** The same clock, for an answer of any age: only to say when it was given. */
const anyAge = (clock) => ({ ...clock, windowMs: Number.POSITIVE_INFINITY });

/** That no answer is about it, and when one was given that is too old to count. An answer
    to something else is no reason to look further. */
const noAnswer = (answers, about, clock) => {
	const late = newestAbout(answers, about, anyAge(clock));
	const told =
		late === undefined
			? ""
			: `; the last one was given at ${late.at}, too long ago to count`;
	const what = about.kind === "accept" ? "slice at this commit" : "file";
	const note = `no answer of the developer in the last ${clock.windowMs / 60_000} min is to a question that names this ${what}${told}: ask them the question given here, with its header and the order of its options as they are, then run this call again`;
	return { ...refusedFor(note), isMissing: true };
};

/** Why nothing may be recorded on the answer `last`, or null when it is a yes to this. */
const noteOn = (last, about) => {
	if (last.decision !== undefined) return keptNote(last, about);
	return rawNote(last) ?? (saidOf(last, about) === "yes" ? null : noNote(last));
};

/** The human answer behind what is to be recorded, the approval or the acceptance
    (`about.kind`) of `about.artifact`, among the gathered `answers`: the newest that is
    about it decides. `{ last }`, or `{ note, isRefused }` with why nothing may be recorded,
    `isMissing` when no answer is about it. An answer near that cannot be read may be a newer
    no, so then none is a proof. */
export const judgeAnswers = (answers, about, clock) => {
	const broken = answers.find((one) => one.isNear && one.problem !== undefined);
	if (broken !== undefined)
		return refusedFor(
			`${broken.problem}: it may hold a no; delete it, then ask the developer again`,
		);
	const found = newestAbout(answers, about, clock);
	if (found === undefined) return noAnswer(answers, about, clock);
	const note = noteOn(found, about);
	return note === null ? { last: found } : refusedFor(note);
};

/** judgeAnswers for a call from `root`. */
const answerFor = (about, root, clock) => {
	const place = approvalPlaceOf(about.artifact, root);
	if (place.outside) return { note: "outside git repository" };
	if (place.problem) return refusedFor(place.problem);
	let answers;
	try {
		answers = gatherAnswers(place, featureOf(about.artifact));
	} catch (error) {
		return refusedFor(`cannot tell whose answer counts: ${error.message}`);
	}
	return judgeAnswers(answers, about, clock);
};

const NOT_KEPT =
	"the night is on, and only an answer of the developer that odin run kept for this very file counts: nothing was recorded. End your turn; odin run asks them in the morning";

/** What judgeAnswers `found`, where only a kept yes that names the file counts. A kept
    approval names its contracts; a kept acceptance may be of the whole feature. */
const keptOnly = (found, { kind }) => {
	if (found.isRefused && !found.isMissing) return found;
	const decision = found.last?.decision;
	const isIt = decision !== undefined && (kind === "approve" || decision.file);
	return isIt ? found : refusedFor(NOT_KEPT);
};

/** Where the approval (or with `kind` "accept" the acceptance, acceptance.mjs) of
    `artifact` came from: `{ provenance: { asked_at, session_id, questions }, note: null,
    question_at }` from the human answer that counts for it (judgeAnswers), at most
    `windowMs` old (5 s ahead allowed), which the cycle hook wrote in
    `<git-dir>/odin/last-answer.json`; else `{ provenance: null, note, isRefused, question }`
    with why nothing may be recorded, and the question to ask when nobody answered one, else
    null. Only outside git nothing is refused. `bound` are the questions of
    bound-question.mjs that ask for just this, the one to print first. For an acceptance
    `commit` is the accepted one, `isIn(commits)` says whether one of `commits` holds it
    (answer-scope.mjs), and `since` is when its contract was approved (ms). In a session of
    the night nothing may be recorded unless that answer is one that `odin run` kept for just
    this file (night-own.mjs).
    `options` sets `now` (ms) and `windowMs` for tests. */
export const provenanceFor = (artifact, root, options = {}) => {
	const {
		kind = "approve",
		now = Date.now(),
		windowMs = ANSWER_WINDOW_MS,
		isIn = () => false,
		bound = [],
		commit,
		since,
	} = options;
	const about = { artifact, kind, isIn, bound, commit, since };
	const judged = answerFor(about, root, { now, windowMs });
	const found = isNightSession(artifact, root)
		? keptOnly(judged, about)
		: judged;
	if (found.last !== undefined) return provenanceOf(found.last);
	const { note, isRefused = false, isMissing = false } = found;
	const question = isMissing ? (bound[0]?.question ?? null) : null;
	return { provenance: null, note, isRefused, question };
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
    `{ decision: "ask", reason, changes, question }`, with nothing written, when the
    developer gave no yes to just this (provenanceFor), each with the validator's `warnings`;
    throws on a broken call. The sidecar keeps `provenance` (provenanceFor), with
    `provenance_note` when it is null. `options`: with `isBuild` the question asks for the
    build too; `now` (ms) and `windowMs` are for tests. */
export const recordApproval = (
	artifact,
	slices = [],
	root = process.cwd(),
	{ isBuild = false, ...clock } = {},
) => {
	const dir = approvedCopyDir(artifact);
	if (!dir) throw new Error(`not under .odin/artifacts/: ${artifact}`);
	const at = nextRecordedAt(datedCopies(artifact));
	const found = validated(artifact, root, { finalizing: true, slices });
	if (found.errors.length) return invalid(found);
	const asked = approveQuestions(artifact);
	const bound = isBuild ? asked.toReversed() : asked;
	const origin = provenanceFor(artifact, root, { ...clock, bound });
	const { provenance, note, question } = origin;
	if (origin.isRefused)
		return ask({ reason: note, warnings: found.warnings, question });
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
	ask: (r) => [
		`reason: ${r.reason}`,
		...r.changes.map((c) => `change: ${c}`),
		...(r.question ? [`question: ${JSON.stringify(r.question)}`] : []),
	],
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
