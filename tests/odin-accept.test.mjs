// tests/odin-accept.test.mjs: `odin accept <slice-file> --commit <sha>` records that the
// developer accepted a built slice: an append-only JSON record in the slice's evidence
// folder with the full commit, the governing contract hash, the time and where the answer
// came from. It is refused without a holding approval, and broken for a commit git cannot
// resolve, a file that is no slice, or an earlier record that cannot be read. Real
// repositories; the command runs in-process through the dispatcher.

import { createHash } from "node:crypto";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	acceptancesOf,
	recordAcceptance,
} from "../skills/_shared/acceptance.mjs";
import { marksOf } from "../skills/_shared/bound-question.mjs";
import { acceptCommand } from "../src/accept.ts";
import { runCli } from "../src/cli.ts";
import { envelopeSchema } from "../src/contract.ts";
import { validate } from "./helpers/json-schema.ts";
import { preflightAt, redAt } from "./helpers/next-fixtures.mjs";
import { recordApproval } from "./helpers/said-yes.mjs";
import {
	docText,
	featureFile,
	git,
	gitDirOf,
	ignoredOdinRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);
const { temp, clean } = temps("odin-accept-");
afterEach(clean);

const EVIDENCE = ".odin/evidence/features/alpha/slices/01-s1";

/** A repository with an approved slice s1 and a commit that builds it. */
const built = ({ approve = true } = {}) => {
	const root = temp();
	const dir = ignoredOdinRepo(root);
	const slice = featureFile(dir, "alpha", "slices/01-s1.md", { id: "s1" });
	if (approve) recordApproval(slice, ["s1"], dir);
	put(dir, "src/a.ts", "export const a = 1;\n");
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", "s1");
	const commit = git(dir, "rev-parse", "HEAD");
	prove(dir, commit);
	return { root, dir, slice, commit };
};

/** Puts s1's proofs at `commit` on record: `odin accept` asks for them
    (odin-accept-gate.test.mjs). */
const prove = (dir, commit) => {
	const fields = { base: git(dir, "rev-parse", `${commit}^`), slice: "s1" };
	preflightAt(dir, commit, "acceptable", fields);
	redAt(dir, commit, "B1", fields);
};

const accept = (cwd, ...args) => {
	const { text, exitCode } = runCli(["accept", ...args], { cwd });
	const envelope = JSON.parse(text);
	expect(validate(envelope, envelopeSchema(acceptCommand))).toEqual([]);
	return { exitCode, envelope };
};

const recordsIn = (dir) =>
	readdirSync(join(dir, EVIDENCE)).filter((n) => n.startsWith("accepted-"));

const contractHash = (dir) =>
	readdirSync(join(dir, EVIDENCE))
		.map((n) => /^approved-(.*)\.md$/.exec(n)?.[1])
		.find(Boolean);

/** The developer's yes in `dir` to slice s1 as it is at the commit `rev`. */
const answer = (dir, at = new Date().toISOString(), rev = "HEAD") => {
	const question = `Accept alpha/01-s1 at ${git(dir, "rev-parse", rev)}?`;
	const questions = [
		{
			header: "Checkpoint",
			question_sha256: createHash("sha256").update(question).digest("hex"),
			answer: "Accept",
		},
	];
	return put(
		gitDirOf(dir),
		"odin/last-answer.json",
		JSON.stringify({
			at,
			session_id: "session",
			worktree: dir,
			questions,
			...marksOf([{ question }], questions),
		}),
	);
};

describe("odin accept: what comes next", () => {
	it.each([["main"], ["--detach"]])(
		"from a checkout on %s, not the feature's branch: the accepted feature's next step",
		(at) => {
			const dir = ignoredOdinRepo(temp());
			const branch = "feat/a";
			const doc = (rel, id) =>
				featureFile(dir, "alpha", rel, {
					id,
					branch,
					buildBranch: id === "intent" ? "" : branch,
				});
			for (const [rel, id] of [
				["intent.md", "intent"],
				["slices/01-s1.md", "s1"],
				["slices/02-s2.md", "s2"],
			])
				expect(recordApproval(doc(rel, id), [id], dir).decision).toBe(
					"recorded",
				);
			const other = featureFile(dir, "zeta", "intent.md", {
				id: "z",
				status: "in-review",
			});
			put(
				dir,
				".odin/artifacts/designs/x.md",
				docText({ id: "x", status: "in-review" }),
			);
			git(dir, "switch", "-q", "-c", branch);
			put(dir, "src/a.ts", "export const a = 1;\n");
			git(dir, "add", "-A");
			git(dir, "commit", "-q", "-m", "s1");
			const commit = git(dir, "rev-parse", "HEAD");
			prove(dir, commit);
			git(dir, "switch", "-q", ...(at === "main" ? [at] : [at, "main"]));
			const slice = `${dir}/.odin/artifacts/features/alpha/slices/01-s1.md`;
			answer(dir, undefined, commit);
			const { envelope } = accept(dir, slice, "--commit", commit);
			expect(envelope.data?.decision, JSON.stringify(envelope)).toBe(
				"recorded",
			);
			expect(envelope.next).toBe(
				"/odin:implement .odin/artifacts/features/alpha/slices/02-s2.md",
			);
			expect(envelope.next).not.toContain(other);
		},
		TIMEOUT,
	);
});

describe("odin accept: the last answer beside the approval of the contract", () => {
	const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();
	/** The last answer: when its question was asked, and when it was given. */
	const answered = (dir, question_at, at) => {
		const file = answer(dir, at);
		const last = JSON.parse(readFileSync(file, "utf-8"));
		writeFileSync(file, JSON.stringify({ ...last, question_at }));
	};

	it(
		"one given before the approval is none for the acceptance: the question is given",
		() => {
			const { dir, slice, commit } = built({ approve: false });
			answered(dir, ago(60), ago(30));
			recordApproval(slice, ["s1"], dir);
			expect(recordAcceptance(slice, commit, dir)).toMatchObject({
				decision: "refused",
				question: { header: expect.stringMatching(/\.q$/) },
			});
			answered(dir, null, undefined);
			expect(recordAcceptance(slice, commit, dir).decision).toBe("recorded");
		},
		TIMEOUT,
	);

	it(
		"asked before the approval and answered after it is refused, also when the contract is the same",
		() => {
			const { dir, slice, commit } = built();
			answered(dir, ago(60), new Date(Date.now() + 1000).toISOString());
			const { exitCode, envelope } = accept(dir, slice, "--commit", commit);
			expect(exitCode).toBe(1);
			expect(envelope.data.reason).toBe(
				"its contract was approved after the question of the last answer was asked; ask for the acceptance again",
			);
			expect(recordsIn(dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it.each([[undefined], [null]])(
		"an answer whose question has no time (%s) refuses nothing",
		(question_at) => {
			const { dir, slice, commit } = built();
			answered(dir, question_at, new Date(Date.now() + 1000).toISOString());
			expect(recordAcceptance(slice, commit, dir).decision).toBe("recorded");
		},
		TIMEOUT,
	);
});

describe("odin accept: recording", () => {
	it(
		"keeps the full commit, the contract hash, the time and the human answer",
		() => {
			const { dir, slice, commit } = built();
			answer(dir);
			const { exitCode, envelope } = accept(
				dir,
				slice,
				"--commit",
				commit.slice(0, 10),
			);
			expect(exitCode).toBe(0);
			expect(envelope.data).toMatchObject({
				decision: "recorded",
				commit,
				contract_hash: contractHash(dir),
				build_branch: "main",
				provenance: { session_id: "session" },
				provenance_note: null,
			});
			const [name] = recordsIn(dir);
			expect(basename(envelope.data.record)).toBe(name);
			const kept = JSON.parse(readFileSync(join(dir, EVIDENCE, name), "utf-8"));
			expect(kept).toEqual({
				commit,
				contract_hash: contractHash(dir),
				build_branch: "main",
				recorded_at: envelope.data.recorded_at,
				provenance: envelope.data.provenance,
			});
		},
		TIMEOUT,
	);

	it(
		"is refused with the time of an answer that is too old, and with the question",
		() => {
			const { dir, slice, commit } = built();
			const at = new Date(Date.now() + 1000).toISOString();
			answer(dir, at);
			const now = Date.parse(at) + 16 * 60_000;
			expect(recordAcceptance(slice, commit, dir, { now })).toMatchObject({
				decision: "refused",
				reason: expect.stringContaining(
					`the last one was given at ${at}, too long ago to count: ask them`,
				),
				question: { header: expect.stringMatching(/\.q$/) },
			});
			expect(recordsIn(dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"is append-only: accepting the same commit again adds a later record",
		() => {
			const { dir, slice, commit } = built();
			answer(dir);
			const first = accept(dir, slice, "--commit", commit).envelope.data;
			const before = readFileSync(first.record, "utf-8");
			const second = accept(dir, slice, "--commit", commit).envelope.data;
			expect(recordsIn(dir)).toHaveLength(2);
			expect(readFileSync(first.record, "utf-8")).toBe(before);
			expect(Date.parse(second.recorded_at)).toBeGreaterThan(
				Date.parse(first.recorded_at),
			);
			expect(acceptancesOf(slice).latest.recorded_at).toBe(second.recorded_at);
		},
		TIMEOUT,
	);

	it(
		"allowed additions after the approval keep the contract it names",
		() => {
			const { dir, slice, commit } = built();
			answer(dir);
			appendFileSync(slice, "- 2026-11-21: a note.\n");
			const { exitCode, envelope } = accept(dir, slice, "--commit", commit);
			expect(exitCode).toBe(0);
			expect(envelope.data.contract_hash).toBe(contractHash(dir));
		},
		TIMEOUT,
	);

	it(
		"a linked worktree records in the main checkout, with its own answer and branch",
		() => {
			const { root, dir, slice } = built();
			const worktree = `${root}/wt`;
			git(dir, "worktree", "add", "-q", "-b", "feat/x", worktree);
			put(worktree, "src/b.ts", "export const b = 1;\n");
			git(worktree, "add", "-A");
			git(worktree, "commit", "-q", "-m", "s1 b");
			prove(worktree, git(worktree, "rev-parse", "HEAD"));
			answer(worktree);
			const { envelope } = accept(worktree, slice, "--commit", "HEAD");
			expect(envelope.data).toMatchObject({
				commit: git(worktree, "rev-parse", "HEAD"),
				build_branch: "feat/x",
				provenance: { session_id: "session" },
			});
			expect(recordsIn(dir)).toHaveLength(1);
			expect(existsSync(join(worktree, ".odin"))).toBe(false);
			// From the main checkout, the one branch holding the commit is still found.
			const again = accept(dir, slice, "--commit", "feat/x").envelope.data;
			expect(again.build_branch).toBe("feat/x");
		},
		TIMEOUT,
	);
});

/** The number of the line `text` of `file`. */
const lineOf = (file, text) =>
	readFileSync(file, "utf-8").split("\n").indexOf(text) + 1;

describe("odin accept: from written evidence", () => {
	it(
		"never claims a human answer, even a fresh one, and names where it is written",
		() => {
			const { dir, slice, commit } = built();
			answer(dir);
			const where = `${slice}:${lineOf(slice, "## Developer Context") + 2}`;
			const { exitCode, envelope } = accept(
				dir,
				slice,
				"--commit",
				commit,
				"--evidence",
				where,
			);
			expect(exitCode).toBe(0);
			expect(envelope.data.provenance).toBeNull();
			expect(envelope.data.provenance_note).toBe(
				`no human answer claimed: the developer's acceptance is written at ${where}`,
			);
			expect(acceptancesOf(slice).latest.provenance).toBeNull();
		},
		TIMEOUT,
	);

	it.each([
		["no line number", (slice) => slice],
		["a line past its end", (slice) => `${slice}:9999`],
		["a blank line", (slice) => `${slice}:${lineOf(slice, "# Slice s1") - 1}`],
		["a missing file", (slice) => `${slice}.gone:1`],
	])(
		"a place with %s is broken, nothing written",
		(_name, place) => {
			const { dir, slice, commit } = built();
			const { exitCode, envelope } = accept(
				dir,
				slice,
				"--commit",
				commit,
				"--evidence",
				place(slice),
			);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^--evidence .* is not <path:line> of a written line$/,
			);
			expect(recordsIn(dir)).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("odin accept: refused, nothing written", () => {
	it.each([
		["feat/typo", "is not a local branch"],
		["origin/main", "is not a local branch"],
		["feat/other", "does not hold the commit"],
	])(
		"a slice whose build_branch is %s",
		(name, why) => {
			const { dir, slice, commit } = built();
			answer(dir);
			git(dir, "branch", "feat/other", "HEAD~1");
			git(dir, "update-ref", "refs/remotes/origin/main", commit);
			const text = readFileSync(slice, "utf-8");
			const naming = (branch) =>
				writeFileSync(
					slice,
					text.replace("status:", `build_branch: ${branch}\nstatus:`),
				);
			naming(name);
			const { exitCode, envelope } = accept(dir, slice, "--commit", commit);
			expect(exitCode).toBe(1);
			expect(envelope.data).toMatchObject({
				decision: "refused",
				reason: `its build_branch ${name} ${why}${why.startsWith("does") ? ` ${commit.slice(0, 7)}` : ""}`,
				changes: [],
			});
			expect(recordsIn(dir)).toEqual([]);
			naming("main");
			expect(accept(dir, slice, "--commit", commit).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a slice never approved, and one changed beyond its approval",
		() => {
			const plain = built({ approve: false });
			const never = accept(plain.dir, plain.slice, "--commit", plain.commit);
			expect(never.exitCode).toBe(1);
			expect(never.envelope.data).toMatchObject({
				decision: "refused",
				reason: "its contract has no approval",
			});
			const { dir, slice, commit } = built();
			const text = readFileSync(slice, "utf-8");
			writeFileSync(slice, text.replace("is rejected", "is dropped"));
			const changed = accept(dir, slice, "--commit", commit);
			expect(changed.exitCode).toBe(1);
			expect(changed.envelope.data).toMatchObject({
				decision: "refused",
				reason: "its contract changed since it was approved",
			});
			expect(changed.envelope.data.changes.join("\n")).toContain("is dropped");
			expect(recordsIn(dir)).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("odin accept: broken calls", () => {
	const broken = ({ exitCode, envelope }, pattern) => {
		expect(exitCode).toBe(2);
		expect(envelope.status).toBe("broken");
		expect(envelope.summary).toMatch(pattern);
	};

	it(
		"a commit git cannot resolve, no commit, no file, and a file that is no slice",
		() => {
			const { dir, slice, commit } = built();
			broken(
				accept(dir, slice, "--commit", "0123456789"),
				/^--commit 0123456789 does not name a commit$/,
			);
			// Neither can be worked out here: the slice records no build_branch, and with
			// no intent.md a reconcile is pending, so the call names the flag to pass.
			broken(
				accept(dir, slice),
				/^cannot work out the candidate: .*; pass --commit <sha>$/,
			);
			broken(
				accept(dir, "--commit", commit),
				/^cannot work out the slice file: .*; pass <slice-file>$/,
			);
			const intent = featureFile(dir, "alpha", "intent.md", { id: "alpha" });
			recordApproval(intent, [], dir);
			broken(
				accept(dir, intent, "--commit", commit),
				/^not a feature's slice file/,
			);
			expect(recordsIn(dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"an earlier record that cannot be read is never written over in silence",
		() => {
			const { dir, slice, commit } = built();
			put(dir, `${EVIDENCE}/accepted-x.json`, "{");
			broken(
				accept(dir, slice, "--commit", commit),
				/^unreadable acceptance record: .*accepted-x\.json \(not JSON\)$/,
			);
			expect(recordsIn(dir)).toEqual(["accepted-x.json"]);
		},
		TIMEOUT,
	);
});

describe("reading acceptance records", () => {
	it(
		"no record is null; a malformed, unreadable or tied one throws",
		() => {
			const { dir, slice, commit } = built();
			expect(acceptancesOf(slice).latest).toBeNull();
			answer(dir);
			const human = recordAcceptance(slice, commit, dir).record.provenance;
			const [question] = human.questions;
			const written = { evidence: `${slice}:1` };
			const { path, record } = recordAcceptance(slice, commit, dir, written);
			const beside = (name, text) =>
				writeFileSync(join(dirname(path), name), text);
			expect(acceptancesOf(slice).latest).toEqual(record);

			// The same record under another name is one answer, not a tie.
			beside("accepted-copy.json", JSON.stringify(record));
			expect(acceptancesOf(slice).latest).toEqual(record);

			const other = { ...record, contract_hash: "0".repeat(64) };
			beside("accepted-copy.json", JSON.stringify(other));
			expect(() => acceptancesOf(slice).latest).toThrow(
				/^cannot tell which acceptance record is the latest: /,
			);
			// Accepting again settles a tie.
			recordAcceptance(slice, commit, dir);
			expect(acceptancesOf(slice).latest).toMatchObject({ commit });

			for (const bad of [
				null,
				{ ...record, commit: "abc" },
				{ ...record, contract_hash: undefined },
				{ ...record, recorded_at: "soon" },
				{ ...record, provenance: undefined },
				{ ...record, build_branch: 1 },
				...[
					{},
					{ ...human, asked_at: "soon" },
					{ ...human, session_id: 1 },
					{ ...human, questions: {} },
					{ ...human, questions: [{}] },
					{ ...human, questions: [{ ...question, question_sha256: "q" }] },
				].map((provenance) => ({ ...record, provenance })),
			]) {
				beside("accepted-bad.json", JSON.stringify(bad));
				expect(() => acceptancesOf(slice).latest).toThrow(
					/^malformed acceptance record: /,
				);
			}
			mkdirSync(join(dirname(path), "accepted-dir.json"));
			beside("accepted-bad.json", JSON.stringify(record));
			expect(() => acceptancesOf(slice).latest).toThrow(
				/^unreadable acceptance record: /,
			);
		},
		TIMEOUT,
	);
});
