// tests/approval-provenance.test.mjs — W3c Slice 1 (provenance), item P3: the cycle hook
// keeps the latest human answer of a worktree at `<git-dir>/odin/last-answer.json`
// (option labels and question hashes, never question or free text), and `approval.mjs
// record` writes it into the approved copy's sidecar as `provenance` only when it is
// from this worktree and fresh, else `provenance: null` with why. Seams: the hook process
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
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "record-cycle-event.mjs");
const TEST_TIMEOUT = scaled(60_000);
const MINUTE = 60_000;
const NO_ANSWER = "no human answer in the last 15 min in this worktree";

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

/** A last-answer file at `at` (ms) for `worktree`, written as the hook writes it. */
const putAnswer = (dir, { at, worktree = realPosix(dir) }) => {
	const file = lastAnswerOf(dir);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(
		file,
		JSON.stringify({
			at: new Date(at).toISOString(),
			session_id: "s-old",
			worktree,
			questions: RECORDED_QUESTIONS,
		}),
	);
	return file;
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
		"from a linked worktree whose .odin/ lives in the main checkout, the worker's own answer counts, never the main checkout's",
		() => {
			const main = repoOn("main");
			const wt = `${TMP}/wt${count++}`;
			git(main, "worktree", "add", "-q", "-b", "feat/w", wt);
			const brief = putBrief(main, "shared");
			const now = Date.now();
			putAnswer(main, { at: now - MINUTE });
			const fromMain = { now, windowMs: 15 * MINUTE };
			// The worker never answered: the main checkout's answer is not theirs.
			expect(approval.recordApproval(brief, [], wt, fromMain)).toMatchObject({
				provenance: null,
				provenanceNote: NO_ANSWER,
			});
			// The worker answered in its own worktree: that answer is recorded.
			putAnswer(wt, { at: now - 2 * MINUTE });
			expect(
				approval.recordApproval(putBrief(main, "shared2"), [], wt, fromMain)
					.provenance,
			).toMatchObject({ asked_at: new Date(now - 2 * MINUTE).toISOString() });
		},
		TEST_TIMEOUT,
	);

	it(
		"a fresh answer in this worktree is recorded, twice in a row, and kept on disk",
		() => {
			const repo = repoOn();
			runHook(answered(repo, ANSWERS));
			const last = JSON.parse(readFileSync(lastAnswerOf(repo), "utf-8"));
			const first = record(putBrief(repo));
			const expected = {
				asked_at: last.at,
				session_id: "s-p3",
				questions: RECORDED_QUESTIONS,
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
		"a stale, a future or another worktree's answer is no provenance, with why",
		() => {
			const repo = repoOn();
			const now = Date.parse("2026-11-27T12:00:00.000Z");
			for (const [label, answer, options] of [
				["stale", { at: now - 16 * MINUTE }, { now }],
				["future", { at: now + 6000 }, { now }],
				["elsewhere", { at: now, worktree: `${TMP}/elsewhere` }, { now }],
				// An answer given from inside .git or a bare repository names no worktree.
				["no worktree", { at: now, worktree: null }, { now }],
				["narrow window", { at: now - 2 * MINUTE }, { now, windowMs: MINUTE }],
			]) {
				putAnswer(repo, answer);
				const res = record(putBrief(repo, label.replace(" ", "-")), options);
				expect(res.provenance, label).toBeNull();
				// This worktree's own old answer is told, with the way on.
				const late = `; the last one was given at ${new Date(answer.at).toISOString()}, too long ago to count: ask the developer again, then record it again`;
				const note =
					{
						stale: `${NO_ANSWER}${late}`,
						"narrow window": `no human answer in the last 1 min in this worktree${late}`,
					}[label] ?? NO_ANSWER;
				expect(res.provenanceNote, label).toBe(note);
				expect(sidecarOf(res.copy), label).toMatchObject({
					provenance: null,
					provenance_note: note,
				});
			}
			// Edges: 5 s ahead (a clock a little apart) and exactly 15 min old still hold.
			for (const at of [now + 5000, now - 15 * MINUTE]) {
				putAnswer(repo, { at });
				const res = record(putBrief(repo, `edge-${count++}`), { now });
				expect(res.provenance?.asked_at).toBe(new Date(at).toISOString());
			}
			// No answer file at all.
			rmSync(lastAnswerOf(repo));
			expect(record(putBrief(repo, "none"), { now }).provenanceNote).toBe(
				NO_ANSWER,
			);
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
				expect(res.decision, label).toBe("recorded");
				expect(res.provenance, label).toBeNull();
				expect(res.provenanceNote, label).toContain(file);
				expect(res.provenanceNote, label).toContain(words);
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
		"odin approve record surfaces provenance and its note, valid against --schema",
		() => {
			const repo = repoOn();
			const schema = runOdin(["approve", "--schema"], repo).json();
			const none = runOdin(["approve", "record", putBrief(repo)], repo).json();
			expect(none.data).toMatchObject({
				decision: "recorded",
				provenance: null,
				provenance_note: NO_ANSWER,
			});
			runHook(answered(repo, ANSWERS));
			const fresh = runOdin(
				["approve", "record", putBrief(repo, "fresh")],
				repo,
			).json();
			expect(fresh.data).toMatchObject({
				decision: "recorded",
				provenance: { session_id: "s-p3", questions: RECORDED_QUESTIONS },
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
