// tests/cycle-shards.test.mjs — W3c Slice 1 (provenance), items P1 and P2: the ask marker
// says which session, worktree and branch asked, from ONE `git rev-parse` per hook call;
// the cycle log is one shard per worktree under `<git-common-dir>/odin/cycles/`, read
// together with the legacy `cycles.jsonl` by every reader (the cycles CLI, which
// pr-summary embeds, `odin stats`, `odin status` and merge-cleanup). Seams: the hook
// process with the event JSON on stdin (a `--import` preload counts its spawns), the
// cycles CLI, `odin stats` / `odin status` in-process, and readAllCycleLogs.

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
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import * as cycles from "../skills/_shared/cycles.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { runCli } from "../src/cli.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "record-cycle-event.mjs");
const READER = join(ROOT, "skills", "_shared", "cycles.mjs");
const SPAWN_LOG = pathToFileURL(
	join(ROOT, "tests", "helpers", "spawn-log.mjs"),
);
const TEST_TIMEOUT = scaled(60_000);

const TMP = mkdtempSync(join(tmpdir(), "odin-w3c-")).replaceAll("\\", "/");
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

let count = 0;
function repoOn(branch) {
	const dir = initRepo(`${TMP}/r${count++}`);
	if (branch !== "main") git(dir, "switch", "-q", "-c", branch);
	return dir;
}

const commonDir = (dir) =>
	git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
const odinDir = (dir) => resolve(commonDir(dir), "odin");
const legacyLog = (dir) => join(odinDir(dir), "cycles.jsonl");
const shardDir = (dir) => join(odinDir(dir), "cycles");

function runHook(event, { env, preload = false } = {}) {
	const res = spawnSync(
		process.execPath,
		[...(preload ? [`--import=${SPAWN_LOG.href}`] : []), HOOK],
		{
			input: JSON.stringify(event),
			encoding: "utf-8",
			timeout: scaled(10_000),
			env: { ...process.env, ...env },
		},
	);
	expect(res.stderr).toBe("");
	expect(res.status).toBe(0);
	return res.stdout;
}

function runReader(cwd, ...args) {
	const res = spawnSync(process.execPath, [READER, ...args], {
		cwd,
		encoding: "utf-8",
		timeout: scaled(20_000),
	});
	return {
		status: res.status,
		lines: (res.stdout ?? "").split(/\r?\n/).filter(Boolean),
		stdout: res.stdout ?? "",
		stderr: res.stderr ?? "",
	};
}

const inProcess = (command, cwd) => {
	const { text, exitCode } = runCli([command], { cwd });
	return { exitCode, envelope: JSON.parse(text) };
};

const T0 = Date.parse("2026-11-20T10:00:00.000Z");
const at = (minute) => new Date(T0 + minute * 60_000).toISOString();
const stage = (minute, name, branch = "main") => ({
	v: 1,
	time: at(minute),
	branch,
	session: "s1",
	event: "stage",
	stage: name,
	via: "skill",
});

const writeLines = (path, lines) => {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(
		path,
		`${lines.map((l) => (typeof l === "string" ? l : JSON.stringify(l))).join("\n")}\n`,
	);
};

const askEvent = (cwd, fields = {}) => ({
	hook_event_name: "PreToolUse",
	tool_name: "AskUserQuestion",
	tool_use_id: "toolu_m",
	session_id: "s9",
	cwd,
	tool_input: { questions: [{ question: "Secret A?", options: [] }] },
	...fields,
});

const expansion = (cwd, name = "odin:implement") => ({
	hook_event_name: "UserPromptExpansion",
	command_name: name,
	session_id: "s1",
	cwd,
});

/** The shard name the contract gives a worktree: its sanitised basename, `-`, and the
    first 8 hex of sha256 of its real posix path (lower-cased on win32). */
const expectedShard = (worktree) => {
	const real = realPosix(worktree);
	const key = process.platform === "win32" ? real.toLowerCase() : real;
	const hex = createHash("sha256").update(key).digest("hex").slice(0, 8);
	return `${basename(key).replace(/[^\w.-]/g, "_")}-${hex}.jsonl`;
};

describe("W3c P1: the ask marker", () => {
	it(
		"holds when, which session, which worktree and which branch asked",
		() => {
			const repo = repoOn("feat/x");
			const before = Date.now();
			expect(runHook(askEvent(repo))).toBe("");
			const marker = join(odinDir(repo), "asks", "toolu_m.json");
			const rec = JSON.parse(readFileSync(marker, "utf-8"));
			expect(Object.keys(rec).sort()).toEqual(
				["at", "branch", "questions", "session_id", "worktree"].sort(),
			);
			// What was asked: headers and hashes, never the text.
			expect(rec.questions).toEqual([
				{
					header: null,
					question_sha256: createHash("sha256")
						.update("Secret A?")
						.digest("hex"),
				},
			]);
			expect(rec).toMatchObject({
				session_id: "s9",
				worktree: realPosix(repo),
				branch: "feat/x",
			});
			expect(rec.at).toBeGreaterThanOrEqual(before);

			// A question asked without a session id, on a detached HEAD.
			const det = repoOn("main");
			git(det, "checkout", "-q", "--detach");
			const { session_id: _dropped, ...noSession } = askEvent(det);
			expect(runHook(noSession)).toBe("");
			const bare = JSON.parse(
				readFileSync(join(odinDir(det), "asks", "toolu_m.json"), "utf-8"),
			);
			expect(bare).toMatchObject({ session_id: null, branch: null });
			expect(bare.worktree).toBe(realPosix(det));
		},
		TEST_TIMEOUT,
	);

	it(
		"an old marker with only its time still times the answer, and is taken",
		() => {
			const repo = repoOn("feat/x");
			const marker = join(odinDir(repo), "asks", "toolu_old.json");
			mkdirSync(dirname(marker), { recursive: true });
			writeFileSync(marker, JSON.stringify({ at: Date.now() - 3000 }));
			runHook({
				...askEvent(repo, { tool_use_id: "toolu_old" }),
				hook_event_name: "PostToolUse",
			});
			const [line] = readAllShardLines(repo);
			expect(line.wait_ms).toBeGreaterThanOrEqual(3000);
			expect(existsSync(marker)).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"each hook call starts exactly one git process: one rev-parse with every answer",
		() => {
			const repo = repoOn("feat/x");
			const events = [
				askEvent(repo),
				{ ...askEvent(repo), hook_event_name: "PostToolUse" },
				{ hook_event_name: "SubagentStart", agent_type: "x", cwd: repo },
				expansion(repo),
			];
			for (const [k, event] of events.entries()) {
				const log = `${TMP}/spawns-${count++}.jsonl`;
				runHook(event, { env: { ODIN_TEST_SPAWN_LOG: log }, preload: true });
				const calls = readFileSync(log, "utf-8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l));
				expect(calls, `event ${k}`).toEqual([
					[
						"git",
						"-C",
						repo,
						"rev-parse",
						"--path-format=absolute",
						"--git-common-dir",
						"--git-dir",
						"--show-toplevel",
					],
				]);
			}
		},
		TEST_TIMEOUT,
	);
});

/** Every record in the repository's shards, parsed. */
function readAllShardLines(repo) {
	const dir = shardDir(repo);
	return readdirSync(dir).flatMap((name) =>
		readFileSync(join(dir, name), "utf-8")
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l)),
	);
}

describe("W3c P2: one cycle shard per worktree", () => {
	it(
		"two worktrees write two shards; a removed worktree's lines still count",
		() => {
			const repo = repoOn("feat/a");
			const wt = `${TMP}/wt-b${count++}`;
			git(repo, "worktree", "add", "-q", "-b", "feat/b", wt);
			runHook(expansion(repo));
			runHook(expansion(wt, "odin:validate"));
			expect(existsSync(legacyLog(repo))).toBe(false);
			const names = readdirSync(shardDir(repo)).sort();
			expect(names).toEqual([expectedShard(repo), expectedShard(wt)].sort());
			const own = (name) =>
				readFileSync(join(shardDir(repo), name), "utf-8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l));
			expect(own(expectedShard(repo))).toMatchObject([
				{ branch: "feat/a", stage: "implement" },
			]);
			expect(own(expectedShard(wt))).toMatchObject([
				{ branch: "feat/b", stage: "validate" },
			]);

			git(repo, "worktree", "remove", wt);
			const { exitCode, envelope } = inProcess("stats", repo);
			expect(exitCode).toBe(0);
			expect(envelope.data.cycles.branches.map((b) => b.branch).sort()).toEqual(
				["feat/a", "feat/b"],
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"stats, status and the cycles reader see the legacy log and the shards together",
		() => {
			const repo = repoOn("main");
			writeLines(legacyLog(repo), [stage(0, "design")]);
			const shard = join(shardDir(repo), "other-0000aaaa.jsonl");
			writeLines(shard, [stage(10, "implement")]);
			// A half-written temp file is never read.
			writeLines(join(shardDir(repo), "other-0000aaaa.jsonl.42.tmp"), [
				stage(20, "validate"),
			]);

			const stats = inProcess("stats", repo).envelope.data;
			expect(stats.cycles.branches[0].stages.map((s) => s.stage)).toEqual([
				"design",
				"implement",
			]);
			const status = inProcess("status", repo).envelope.data;
			expect(status.activity).toMatchObject({
				status: "ok",
				stage: "implement",
			});
			const reader = runReader(repo);
			expect(reader.status).toBe(0);
			expect(reader.lines).toEqual(
				expect.arrayContaining([
					`log: ${legacyLog(repo)}`,
					`log: ${shard}`,
					`stage: ${at(0)} design (10m 00s)`,
					`stage: ${at(10)} implement (0s)`,
				]),
			);
			expect(reader.stdout).not.toContain("validate");
		},
		TEST_TIMEOUT,
	);

	it(
		"--archive moves a branch's lines out of every file and unlinks an emptied shard",
		() => {
			const repo = repoOn("main");
			const [x1, x2, x3] = [1, 2, 3].map((n) =>
				JSON.stringify(stage(n, `x${n}`, "feat/x")),
			);
			const [m1, m2] = [4, 5].map((n) => JSON.stringify(stage(n, `m${n}`)));
			const shardA = join(shardDir(repo), "a-00000001.jsonl");
			const shardB = join(shardDir(repo), "b-00000002.jsonl");
			writeLines(legacyLog(repo), [x1, m1]);
			writeLines(shardA, [x2]);
			writeLines(shardB, [m2, x3]);
			const archive = join(odinDir(repo), "cycles-archive.jsonl");

			const res = runReader(repo, "--archive", "--branch", "feat/x");
			expect(res.stderr).toBe("");
			expect(res.stdout).toBe(`archived: 3 line(s) of feat/x to ${archive}\n`);
			expect(readFileSync(archive, "utf-8")).toBe(`${x1}\n${x2}\n${x3}\n`);
			expect(readFileSync(legacyLog(repo), "utf-8")).toBe(`${m1}\n`);
			expect(existsSync(shardA)).toBe(false);
			expect(readFileSync(shardB, "utf-8")).toBe(`${m2}\n`);
			expect(readdirSync(shardDir(repo))).toEqual(["b-00000002.jsonl"]);

			const again = runReader(repo, "--archive", "--branch", "feat/x");
			expect(again.stdout).toBe(
				`archived: 0 line(s) of feat/x to ${archive}\n`,
			);
			expect(readFileSync(archive, "utf-8")).toBe(`${x1}\n${x2}\n${x3}\n`);
		},
		TEST_TIMEOUT,
	);

	it(
		"a corrupt line's diagnostic names the file it is in",
		() => {
			const repo = repoOn("main");
			writeLines(legacyLog(repo), [stage(0, "design")]);
			const shard = join(shardDir(repo), "bad-0000beef.jsonl");
			writeLines(shard, ["{broken", stage(5, "implement")]);
			const reader = runReader(repo);
			expect(reader.status).toBe(0);
			expect(reader.lines.at(-1)).toBe(
				`diagnostic: 1 unreadable line in ${shard}`,
			);
			const stats = inProcess("stats", repo).envelope;
			expect(stats.data.malformed_lines).toBe(1);
			expect(stats.diagnostics).toContain(
				`1 malformed cycle-log line skipped in ${shard}`,
			);
			const status = inProcess("status", repo).envelope;
			expect(status.diagnostics).toContain(
				`1 malformed cycle-log line skipped in ${shard}`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"a cycles/ that is no folder, a dangling link or an unreadable shard is broken, never empty",
		() => {
			const asFile = repoOn("main");
			writeLines(join(odinDir(asFile), "cycles"), ["x"]);
			const dangling = repoOn("main");
			mkdirSync(odinDir(dangling), { recursive: true });
			symlinkSync(
				join(odinDir(dangling), "gone"),
				shardDir(dangling),
				"junction",
			);
			const unreadable = repoOn("main");
			mkdirSync(join(shardDir(unreadable), "dir.jsonl"), { recursive: true });
			for (const [repo, word] of [
				[asFile, "not a folder"],
				[dangling, "link to a missing folder"],
				[unreadable, "cannot read"],
			]) {
				const reader = runReader(repo);
				expect(reader.status, word).toBe(2);
				expect(reader.stderr.startsWith("cycles: broken: "), word).toBe(true);
				expect(reader.stderr, word).toContain(word);
				const stats = inProcess("stats", repo);
				expect(stats.exitCode, word).toBe(2);
				expect(stats.envelope.status, word).toBe("broken");
				const status = inProcess("status", repo).envelope.data;
				expect(status.activity.status, word).toBe("unavailable");
				expect(status.activity.reason, word).toContain(word);
				expect(() => cycles.readAllCycleLogs(commonDir(repo)), word).toThrow(
					word,
				);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"readAllCycleLogs merges every file by time, stably, and keeps undated records",
		() => {
			const repo = repoOn("main");
			const common = commonDir(repo);
			expect(cycles.readAllCycleLogs(common)).toEqual({
				exists: false,
				records: [],
				malformed: 0,
				malformedByFile: {},
				files: [],
			});
			const undated = { ...stage(0, "u"), time: "soon" };
			const shard = join(shardDir(repo), "s-00000001.jsonl");
			// l0 was written last with a clock that stepped back: a file's own order holds.
			writeLines(legacyLog(repo), [
				stage(2, "l2"),
				stage(3, "l3"),
				undated,
				stage(5, "l5"),
				stage(0, "l0"),
			]);
			writeLines(shard, [stage(1, "s1"), stage(2, "s2"), "[]", stage(4, "s4")]);
			const read = cycles.readAllCycleLogs(common);
			expect(read.exists).toBe(true);
			expect(read.files).toEqual([legacyLog(repo), shard]);
			expect(read.malformed).toBe(1);
			expect(read.malformedByFile).toEqual({ [shard]: 1 });
			// On a tie (l2, s2) the legacy log goes first; u stays after l3.
			expect(read.records.map((r) => r.stage)).toEqual([
				"s1",
				"l2",
				"s2",
				"l3",
				"u",
				"s4",
				"l5",
				"l0",
			]);
			expect(inProcess("stats", repo).envelope.data.undated_records).toBe(1);

			// A shard folder alone, with no legacy log, exists.
			const only = repoOn("main");
			writeLines(join(shardDir(only), "o-00000001.jsonl"), [stage(1, "o")]);
			expect(cycles.readAllCycleLogs(commonDir(only)).exists).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"from inside .git or a bare repository, the hook writes the legacy log as before",
		() => {
			const repo = repoOn("feat/x");
			const inGit = join(repo, ".git");
			const bare = `${TMP}/bare${count++}`;
			git(TMP, "init", "-q", "--bare", "-b", "main", bare);
			for (const [cwd, branch] of [
				[inGit, "feat/x"],
				[bare, "main"],
			]) {
				expect(runHook(expansion(cwd)), cwd).toBe("");
				expect(runHook(askEvent(cwd)), cwd).toBe("");
				runHook({
					...askEvent(cwd),
					hook_event_name: "PostToolUse",
					tool_response: { answers: { "Secret A?": "x" } },
				});
				const odin = odinDir(cwd);
				expect(existsSync(join(odin, "cycles")), cwd).toBe(false);
				const lines = readFileSync(join(odin, "cycles.jsonl"), "utf-8")
					.split("\n")
					.filter(Boolean)
					.map((l) => JSON.parse(l));
				expect(lines, cwd).toMatchObject([
					{ event: "stage", stage: "implement", branch },
					{ event: "decision", questions: 1, branch },
				]);
				const gitDir = git(cwd, "rev-parse", "--absolute-git-dir");
				const last = JSON.parse(
					readFileSync(join(gitDir, "odin", "last-answer.json"), "utf-8"),
				);
				expect(last.worktree, cwd).toBeNull();
			}
			// The ask marker from inside .git names no worktree.
			runHook(askEvent(inGit, { tool_use_id: "toolu_kept" }));
			const marker = JSON.parse(
				readFileSync(join(odinDir(repo), "asks", "toolu_kept.json"), "utf-8"),
			);
			expect(marker).toMatchObject({ worktree: null, branch: "feat/x" });
		},
		TEST_TIMEOUT,
	);

	it.runIf(process.platform === "win32")(
		"a worktree spelled with another letter case keeps one shard on win32",
		() => {
			const upper = ["C:", "Repo"].join("\\");
			const lower = ["c:", "repo"].join("\\");
			expect(cycles.cycleShardId(upper)).toBe(cycles.cycleShardId(lower));
			expect(cycles.cycleShardId(upper)).toMatch(/^repo-[0-9a-f]{8}$/);
		},
	);
});
