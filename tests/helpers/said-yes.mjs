// tests/helpers/said-yes.mjs: recordApproval and recordAcceptance for a fixture that needs a
// document approved or a slice accepted and is not about whose yes that was. The developer
// says yes to just this at once, and the record is left as an older odin wrote it: with the
// last human answer of the worktree as its provenance, whatever that was to, or with none.
// The human answers of the worktree stay as they were. What an answer may prove is tested
// with the real ones (bound-answer.test.mjs).

import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import * as acceptance from "../../skills/_shared/acceptance.mjs";
import * as approval from "../../skills/_shared/approval.mjs";
import { approveQuestion } from "../../skills/_shared/bound-question.mjs";
import { realPosix } from "../../skills/_shared/real-path.mjs";
import { keepAnswers } from "../../skills/_shared/said-answers.mjs";

/** The yes to `artifact` as `odin run --answer-to` keeps it: to its approval, or with
    `commit` to its acceptance there. */
const yesTo = (artifact, worktree, { now, commit }) => {
	const file = realPosix(artifact);
	const [, feature = null] = /\/features\/([^/]+)\//.exec(file) ?? [];
	const kind = commit === undefined ? "approve" : "accept";
	const about =
		commit === undefined
			? { file: null, contracts: { [file]: readFileSync(artifact, "utf-8") } }
			: { file, commits: [commit] };
	return {
		at: new Date(now).toISOString(),
		session_id: "fixture",
		worktree,
		questions: [
			{
				header: "f1f1f1f1.d",
				question_sha256: "0".repeat(64),
				answer: commit === undefined ? "1. Approve" : "1. Accept",
			},
		],
		decision: {
			...{ id: "f1f1f1f1.d", state: kind, feature, ...about },
			...{ grants: kind, asks: kind },
		},
	};
};

const answerFile = (gitDir) => join(gitDir, "odin", "last-answer.json");

/** Does `act` while `last` is the newest human answer kept in `gitDir`. */
const withAnswer = (gitDir, last, act) => {
	const file = answerFile(gitDir);
	const before = existsSync(file) ? readFileSync(file, "utf-8") : null;
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify(last));
	try {
		return act();
	} finally {
		if (before === null) rmSync(file);
		else writeFileSync(file, before);
	}
};

/** The developer answers `label` to the question `question`, as Odin printed it, in the
    window at `dir`: what the hook keeps for good of it. */
export const answerTo = (
	dir,
	question,
	label,
	{ at = Date.now(), session = "session", worktree = realPosix(dir) } = {},
) => {
	const { commonDir } = approval.approvalPlaceOf(join(dir, "x"), dir);
	const who = {
		at: new Date(at).toISOString(),
		session_id: session,
		worktree,
	};
	keepAnswers(commonDir, who, [question], [label]);
};

/** The question that Odin prints for the approval of `artifact`, also of an approved one. */
export const approvalOf = (artifact) =>
	approval.printedFor(artifact, dirname(artifact), approveQuestion([artifact]));

/** Removes what was answered to Odin's questions in the repository of `dir`. */
export const forgetAnswers = (dir) => {
	const { commonDir } = approval.approvalPlaceOf(join(dir, "x"), dir);
	rmSync(join(commonDir, "odin", "answers"), { recursive: true, force: true });
};

/** Does `act` in a call from `root` while the developer's newest answer is a yes to
    `artifact`: to its approval, or with `commit` (a full id) to its acceptance there. */
export const onYesTo = (
	artifact,
	root,
	act,
	{ now = Date.now(), commit } = {},
) => {
	const { gitDir, worktree } = approval.approvalPlaceOf(artifact, root);
	return gitDir === undefined
		? act()
		: withAnswer(gitDir, yesTo(artifact, worktree, { now, commit }), act);
};

/** Writes the record in `file` again with the provenance that an older odin gave it, and
    gives it. */
const asBefore = (file, artifact, root) => {
	const { gitDir, worktree } = approval.approvalPlaceOf(artifact, root);
	const { last } =
		gitDir === undefined ? {} : approval.readLastAnswer(answerFile(gitDir));
	const clock = { now: Date.now(), windowMs: approval.ANSWER_WINDOW_MS };
	const isFresh =
		last !== undefined && approval.isFreshHere(last, worktree, clock);
	const { provenance_note: _, ...record } = JSON.parse(
		readFileSync(file, "utf-8"),
	);
	const written = isFresh
		? { ...record, provenance: approval.provenanceOf(last).provenance }
		: { ...record, provenance: null, provenance_note: "no human answer" };
	writeFileSync(file, `${JSON.stringify(written, null, 2)}\n`);
	return written;
};

export const recordApproval = (
	artifact,
	slices = [],
	root = process.cwd(),
	options = {},
) => {
	const result = onYesTo(
		artifact,
		root,
		() => approval.recordApproval(artifact, slices, root, options),
		{ now: options.now },
	);
	if (result.decision !== "recorded") return result;
	const sidecar = result.copy.replace(/\.md$/, ".json");
	const { provenance, provenance_note = null } = asBefore(
		sidecar,
		artifact,
		root,
	);
	return { ...result, provenance, provenanceNote: provenance_note };
};

export const recordAcceptance = (
	artifact,
	rev,
	root = process.cwd(),
	options = {},
) => {
	// As one that was written down: its own first line stands for the place.
	const evidence = `${realPosix(artifact)}:1`;
	const result = acceptance.recordAcceptance(artifact, rev, root, {
		evidence,
		...options,
	});
	return result.decision === "recorded"
		? { ...result, record: asBefore(result.path, artifact, root) }
		: result;
};
