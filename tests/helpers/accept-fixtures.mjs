// tests/helpers/accept-fixtures.mjs: `odin accept` run in a fixture repository, what it
// recorded and owes, and the developer's answer as the cycle hook keeps it.

import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { approvalFile } from "../../skills/_shared/approval.mjs";
import { acceptCommand } from "../../src/accept.ts";
import { envelopeSchema } from "../../src/contract.ts";
import { validate } from "./json-schema.ts";
import { odin, S1 } from "./next-fixtures.mjs";
import { answerTo, onYesTo } from "./said-yes.mjs";
import { git, gitDirOf, put } from "./status.mjs";

export const EVIDENCE = ".odin/evidence/features/alpha/slices/01-s1";

export const accept = (cwd, ...args) => {
	const out = odin(cwd, ["accept", ...args]);
	expect(validate(out.envelope, envelopeSchema(acceptCommand))).toEqual([]);
	return out;
};

/** The same call after the developer said yes to just that slice (s1 of alpha when `args`
    name none) at just that commit (HEAD). */
export const acceptYes = (cwd, ...args) => {
	const file = args.find((arg) => arg.endsWith(".md")) ?? S1;
	const at = args.indexOf("--commit");
	const rev = at === -1 ? "HEAD" : args[at + 1];
	const commit = git(cwd, "rev-parse", `${rev}^{commit}`);
	const call = () => accept(cwd, ...args);
	return onYesTo(approvalFile(file, cwd), cwd, call, { commit });
};

export const recordsIn = (dir) =>
	readdirSync(join(dir, EVIDENCE)).filter((n) => n.startsWith("accepted-"));

/** What the refusal names: per missing proof its `what`, with its `run`, or `settled_by`,
    the place of the one whose `run` makes it too. */
export const owedOf = ({ envelope }) => envelope.data.owed;

/** The base every fixture line is judged on: main. */
export const on = (w) => ({ base: w.X });

/** One test of a proof line. */
export const aTest = (id, behaviour, bucket) => ({
	id,
	behaviour,
	bucket,
	two_sided: null,
	two_sided_why: null,
});

/** The latest human answer of the worktree: `answer` to `question`, `ago` ms ago. */
export const answer = (
	dir,
	question,
	picked,
	{ ago = 0, session = "session", worktree = dir } = {},
) => {
	const questions = [
		{
			header: "Checkpoint",
			question_sha256: createHash("sha256").update(question).digest("hex"),
			answer: picked,
		},
	];
	return put(
		gitDirOf(dir),
		"odin/last-answer.json",
		JSON.stringify({
			at: new Date(Date.now() - ago).toISOString(),
			session_id: session,
			worktree,
			questions,
		}),
	);
};

/** The developer's yes in the window at `dir` to the question that Odin prints for slice s1
    of alpha at `commit`; `given` as answerTo takes it. */
export const yesTo = (dir, commit, given) => {
	const args = ["accept", "--check", S1, "--commit", commit];
	const { data, summary } = odin(dir, args).envelope;
	expect(data?.question, summary).toBeTruthy();
	answerTo(dir, data.question, "1. Accept", given);
};
