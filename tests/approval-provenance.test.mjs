// tests/approval-provenance.test.mjs — W3c Slice 1 (provenance), item P3: the cycle hook
// keeps the latest human answer of a worktree at `<git-dir>/odin/last-answer.json`
// (option labels and question hashes, never question or free text), and `approval.mjs
// record` writes it into the approved copy's sidecar as `provenance` only when it is fresh
// and to a question that names the file, else nothing is recorded and it says why; outside
// git, where no hook keeps an answer, `provenance: null`. Seams: the hook process
// with the event JSON on stdin, recordApproval / inspectApproval in-process (clock and
// window injected), and `odin approve` through bin/odin with its --schema.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import * as approval from "../skills/_shared/approval.mjs";
import { cycleShardPath } from "../skills/_shared/cycles.mjs";
import { realPath, realPosix } from "../skills/_shared/real-path.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { answerTo } from "./helpers/said-yes.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "record-cycle-event.mjs");
const TEST_TIMEOUT = scaled(60_000);
const MINUTE = 60_000;
const NO_ANSWER =
	/^no answer of the developer to a question of Odin's is a yes to this file/;

const TMP = realPath(mkdtempSync(join(tmpdir(), "odin-w3c-p3-"))).replaceAll(
	"\\",
	"/",
);
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

let count = 0;
const repoOn = (branch = "feat/x") => {
	const dir = initRepo(`${TMP}/r${count++}`);
	if (branch !== "main") git(dir, "switch", "-q", "-c", branch);
	return dir;
};
const gitDir = (dir) => git(dir, "rev-parse", "--absolute-git-dir");
const lastAnswerOf = (dir) => join(gitDir(dir), "odin", "last-answer.json");
const sha = (text) => createHash("sha256").update(text).digest("hex");

const BRIEF = `---
date: d
author: a
commit: c
branch: b
repository: r
status: in-progress
---

# Brief

### Test Contract: s1

- **Behavior B1**: At capacity, an item is rejected.
  - Example: capacity 2, [A, B], add C -> failure; [A, B] kept.

## Developer Context

- 2026-11-20: intent agreed.
`;

const putBrief = (home, name = "brief") => {
	const path = join(home, ".odin", "artifacts", "designs", `${name}.md`);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, BRIEF);
	return path;
};

const sidecarOf = (copy) =>
	JSON.parse(readFileSync(copy.replace(/\.md$/, ".json"), "utf-8"));

const QUESTIONS = [
	{
		question: "Secret A?",
		header: "Scope",
		options: [{ label: "Keep" }, { label: "Drop" }],
	},
	{
		question: "Secret B?",
		header: "Lane",
		options: [{ label: "fast" }, { label: "normal" }],
	},
	{ question: "Secret C?", options: [{ label: "yes" }] },
];

const answered = (cwd, response) => ({
	hook_event_name: "PostToolUse",
	tool_name: "AskUserQuestion",
	tool_use_id: "toolu_p3",
	session_id: "s-p3",
	cwd,
	tool_input: { questions: QUESTIONS },
	tool_response: response,
});

const ANSWERS = {
	answers: { "Secret A?": "Keep", "Secret B?": "my secret free words" },
};

function runHook(event) {
	const res = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify(event),
		encoding: "utf-8",
		timeout: scaled(10_000),
	});
	return { status: res.status, stdout: res.stdout ?? "" };
}

const RECORDED_QUESTIONS = [
	{ header: "Scope", question_sha256: sha("Secret A?"), answer: "Keep" },
	{ header: "Lane", question_sha256: sha("Secret B?"), answer: "other" },
	{ header: null, question_sha256: sha("Secret C?"), answer: null },
];

/** The question that Odin prints for the briefs `names` of `home`. */
const questionFor = (home, names) =>
	approval.checkApprovals(
		names.map((name) => putBrief(home, name)),
		home,
	).question;

/** The developer's yes at `at` (ms) in the window at `dir` to the briefs `names` of `home`. */
const putAnswer = (dir, { names, home = dir, ...given }) =>
	answerTo(dir, questionFor(home, names), "1. Approve", given);

/** The same yes as the hook gets it. */
const saidYes = (cwd, ...names) => {
	const asked = questionFor(cwd, names);
	return {
		...answered(cwd, { answers: { [asked.question]: "1. Approve" } }),
		tool_input: { questions: [asked] },
	};
};

const record = (path, options) =>
	approval.recordApproval(path, [], dirname(path), options);

describe("W3c P3: the hook keeps the latest human answer of the worktree", () => {
	it(
		"writes labels and question hashes only: free text is other, no answer is null",
		() => {
			const repo = repoOn();
			const before = Date.now();
			expect(runHook(answered(repo, ANSWERS))).toEqual({
				status: 0,
				stdout: "",
			});
			const text = readFileSync(lastAnswerOf(repo), "utf-8");
			for (const secret of ["Secret A", "Secret B", "Secret C", "my secret"])
				expect(text).not.toContain(secret);
			const last = JSON.parse(text);
			expect(Object.keys(last).sort()).toEqual(
				["at", "questions", "session_id", "worktree"].sort(),
			);
			expect(last).toMatchObject({
				session_id: "s-p3",
				worktree: realPosix(repo),
				questions: RECORDED_QUESTIONS,
			});
			expect(Date.parse(last.at)).toBeGreaterThanOrEqual(before - 1);
		},
		TEST_TIMEOUT,
	);

	it(
		"a missing or malformed tool_response writes nothing and never crashes",
		() => {
			const repo = repoOn();
			const { tool_response: _dropped, ...noResponse } = answered(repo, {});
			for (const event of [
				noResponse,
				answered(repo, "Keep"),
				answered(repo, { answers: ["Keep"] }),
				answered(repo, { answers: null }),
				answered(repo, null),
			]) {
				expect(runHook(event)).toEqual({ status: 0, stdout: "" });
				expect(existsSync(lastAnswerOf(repo))).toBe(false);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"a linked worktree keeps its own answer in its own git dir",
		() => {
			const repo = repoOn("main");
			const wt = `${TMP}/wt${count++}`;
			git(repo, "worktree", "add", "-q", "-b", "feat/w", wt);
			runHook(answered(wt, ANSWERS));
			expect(existsSync(lastAnswerOf(wt))).toBe(true);
			expect(existsSync(lastAnswerOf(repo))).toBe(false);
			expect(JSON.parse(readFileSync(lastAnswerOf(wt), "utf-8")).worktree).toBe(
				realPosix(wt),
			);
		},
		TEST_TIMEOUT,
	);
});

describe("W3c P3: approval records where the approval came from", () => {
	it(
		"from a linked worktree whose .odin/ lives in the main checkout, an answer to this file counts from either window, and one to another file from none",
		() => {
			const main = repoOn("main");
			const wt = `${TMP}/wt${count++}`;
			git(main, "worktree", "add", "-q", "-b", "feat/w", wt);
			const now = Date.now();
			const clock = { now, windowMs: 15 * MINUTE };
			const askedAt = (name) =>
				approval.recordApproval(putBrief(main, name), [], wt, clock).provenance
					?.asked_at;
			putAnswer(main, { at: now - MINUTE, names: ["shared"] });
			expect(askedAt("shared")).toBe(new Date(now - MINUTE).toISOString());
			expect(askedAt("shared2")).toBeUndefined();
			const names = ["shared2"];
			putAnswer(wt, { at: now - 2 * MINUTE, names, home: main });
			expect(askedAt("shared2")).toBe(new Date(now - 2 * MINUTE).toISOString());
		},
		TEST_TIMEOUT,
	);

	it(
		"a fresh answer in this worktree is recorded, twice in a row, and kept on disk",
		() => {
			const repo = repoOn();
			runHook(saidYes(repo, "brief", "other"));
			const last = JSON.parse(readFileSync(lastAnswerOf(repo), "utf-8"));
			const first = record(putBrief(repo));
			const expected = {
				asked_at: last.at,
				session_id: "s-p3",
				questions: last.questions,
			};
			expect(first).toMatchObject({
				decision: "recorded",
				provenance: expected,
				provenanceNote: null,
			});
			expect(sidecarOf(first.copy).provenance).toEqual(expected);
			expect(sidecarOf(first.copy)).not.toHaveProperty("provenance_note");
			expect(existsSync(lastAnswerOf(repo))).toBe(true);
			const second = record(putBrief(repo, "other"));
			expect(sidecarOf(second.copy).provenance).toEqual(expected);
			expect(approval.inspectApproval(putBrief(repo, "other"))).toMatchObject({
				provenance: "recorded",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"on an answer of two days ago or of the future nothing is recorded, and the question is given",
		() => {
			const repo = repoOn();
			const now = Date.parse("2026-11-27T12:00:00.000Z");
			const DAY = 24 * 60 * MINUTE;
			for (const [label, at] of [
				["none", null],
				["stale", now - DAY - MINUTE],
				["future", now + 6000],
			]) {
				if (at !== null) putAnswer(repo, { at, names: ["brief"] });
				const res = record(putBrief(repo), { now });
				expect(res, label).toMatchObject({
					decision: "ask",
					reason: expect.stringMatching(NO_ANSWER),
					question: { header: expect.stringMatching(/^[0-9a-f]{8}\.q$/) },
				});
				expect(readdirSync(join(repo, ".odin")), label).toEqual(["artifacts"]);
			}
			// Edges: 5 s ahead (a clock a little apart) and exactly a day old still hold. It
			// does not matter from which folder it was given.
			for (const [at, worktree] of [
				[now - DAY, `${TMP}/elsewhere`],
				[now, null],
				[now + 5000, undefined],
			]) {
				const name = `edge-${count++}`;
				putAnswer(repo, { at, worktree, names: [name] });
				const res = record(putBrief(repo, name), { now });
				expect(res.provenance?.asked_at).toBe(new Date(at).toISOString());
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"a corrupt, unreadable or dangling answer file says so; outside git says so",
		() => {
			const repo = repoOn();
			const file = lastAnswerOf(repo);
			mkdirSync(dirname(file), { recursive: true });
			for (const [label, put, words] of [
				["corrupt", () => writeFileSync(file, "{not json"), "not JSON"],
				[
					"shapeless",
					() => writeFileSync(file, JSON.stringify({ at: 5 })),
					"malformed",
				],
				[
					"dangling",
					() => symlinkSync(join(dirname(file), "gone.json"), file, "junction"),
					"link to a missing file",
				],
				["unreadable", () => mkdirSync(file), "cannot read"],
			]) {
				rmSync(file, { recursive: true, force: true });
				put();
				const res = record(putBrief(repo, label));
				expect(res, label).toMatchObject({ decision: "ask", question: null });
				expect(res.reason, label).toContain(file);
				expect(res.reason, label).toContain(words);
			}

			const plain = `${TMP}/plain${count++}`;
			mkdirSync(plain);
			const outside = record(putBrief(plain));
			expect(outside).toMatchObject({
				decision: "recorded",
				provenance: null,
				provenanceNote: "outside git repository",
			});
			expect(approval.inspectApproval(putBrief(plain))).toMatchObject({
				state: "matches",
				provenance: "none",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"an old sidecar without provenance reads as legacy and still passes the tamper check",
		() => {
			const repo = repoOn();
			const path = putBrief(repo);
			putAnswer(repo, { at: Date.now(), names: ["brief"] });
			const res = record(path);
			const sidecar = res.copy.replace(/\.md$/, ".json");
			const {
				provenance: _p,
				provenance_note: _n,
				...old
			} = sidecarOf(res.copy);
			writeFileSync(sidecar, JSON.stringify(old));
			expect(approval.inspectApproval(path)).toEqual({
				state: "matches",
				copy: res.copy,
				provenance: "legacy",
			});
			expect(approval.checkApproval(path, repo).decision).toBe("keep");
		},
		TEST_TIMEOUT,
	);

	it(
		"odin approve record surfaces the refusal with its question, and the provenance, valid against --schema",
		() => {
			const repo = repoOn();
			const schema = runOdin(["approve", "--schema"], repo).json();
			runHook(answered(repo, ANSWERS));
			const none = runOdin(["approve", "record", putBrief(repo)], repo).json();
			expect(none.data).toMatchObject({
				decision: "ask",
				reason: expect.stringMatching(NO_ANSWER),
				question: { options: [{ label: "1. Approve" }, {}] },
			});
			runHook(saidYes(repo, "fresh"));
			const fresh = runOdin(
				["approve", "record", putBrief(repo, "fresh")],
				repo,
			).json();
			expect(fresh.data).toMatchObject({
				decision: "recorded",
				provenance: {
					session_id: "s-p3",
					questions: [{ answer: "1. Approve" }],
				},
				provenance_note: null,
			});
			for (const env of [none, fresh])
				expect(validate(env, schema)).toEqual([]);
		},
		TEST_TIMEOUT,
	);
});

// ---- W3 F1 B8: provenance writes and reads ---------------------------------------

/** The text the hook told Claude, or "" when it said nothing. */
const toldOf = (stdout) =>
	stdout === "" ? "" : JSON.parse(stdout).hookSpecificOutput.additionalContext;

const MULTI = [
	{
		question: "Secret M?",
		header: "Pick",
		multiSelect: true,
		options: [{ label: "Keep" }, { label: "Drop" }, { label: "Later" }],
	},
	{
		question: "Secret N?",
		header: "Pick2",
		multiSelect: true,
		options: [{ label: "Keep" }, { label: "Drop" }],
	},
];

describe("W3 F1 B8: provenance writes and reads", () => {
	it(
		"Q30: a multiSelect answer keeps its picked labels, an unknown one as other, and approval.mjs reads it back",
		() => {
			const repo = repoOn();
			const event = {
				...answered(repo, {
					answers: {
						"Secret M?": ["Keep", "Later"],
						"Secret N?": "Drop, free words",
					},
				}),
				tool_input: { questions: MULTI },
			};
			expect(runHook(event)).toEqual({ status: 0, stdout: "" });
			const read = approval.readLastAnswer(lastAnswerOf(repo));
			expect(read.problem).toBeUndefined();
			expect(read.last.questions.map((q) => q.answer)).toEqual([
				"Keep, Later",
				"Drop, other",
			]);
			expect(readFileSync(lastAnswerOf(repo), "utf-8")).not.toContain(
				"free words",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"Q31: a failed last-answer write leaves no .tmp file behind, and says so",
		() => {
			const repo = repoOn();
			mkdirSync(join(lastAnswerOf(repo), "blocker"), { recursive: true });
			const { status, stdout } = runHook(answered(repo, ANSWERS));
			expect(status).toBe(0);
			expect(toldOf(stdout)).toMatch(/cannot write .*last-answer\.json/);
			const odin = dirname(lastAnswerOf(repo));
			expect(readdirSync(odin).filter((name) => name.endsWith(".tmp"))).toEqual(
				[],
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"Q32: when both the shard append and the last-answer write fail, both are said",
		() => {
			const repo = repoOn();
			const common = realPosix(
				git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"),
			);
			mkdirSync(join(cycleShardPath(common, realPosix(repo)), "blocker"), {
				recursive: true,
			});
			mkdirSync(join(lastAnswerOf(repo), "blocker"), { recursive: true });
			const told = toldOf(runHook(answered(repo, ANSWERS)).stdout);
			expect(told).toMatch(/cannot write .*\.jsonl/);
			expect(told).toMatch(/cannot write .*last-answer\.json/);
		},
		TEST_TIMEOUT,
	);

	it(
		"Q46: when git refuses the caller's worktree, approvalPlaceOf says so, never the artifact's place",
		() => {
			const repo = repoOn();
			const artifact = putBrief(repo);
			const refused = repoOn();
			git(refused, "config", "core.repositoryformatversion", "99");
			const place = approval.approvalPlaceOf(artifact, refused);
			expect(place.problem).toMatch(/git refused the caller's worktree/);
			expect(place.gitDir).toBeUndefined();
		},
		TEST_TIMEOUT,
	);
});
