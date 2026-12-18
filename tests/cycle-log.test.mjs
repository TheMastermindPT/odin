// tests/cycle-log.test.mjs — contract tests for the cycle metrics log, slice
// S15-cycle-metrics of .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md
// (D24). Seams: the hook process (hooks/record-cycle-event.mjs) with the
// event JSON on stdin; hooks/hooks.json read as data; the reader CLI
// (skills/_shared/cycles.mjs) spawned in fixture repositories.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import {
	readAllCycleLogs,
	readCommonDir,
	readHeadBranch,
} from "../skills/_shared/cycles.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { hooksAt, withoutAdditions } from "./helpers/hooks-baseline.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "record-cycle-event.mjs");
const READER = join(ROOT, "skills", "_shared", "cycles.mjs");
const HOOK_COMMAND =
	'node "${CLAUDE_PLUGIN_ROOT}/hooks/record-cycle-event.mjs"';
// hooks.json at the predecessor of S15: every other hook registration stays as it was
// there.
const BASE = "hooks-before-cycle-events";
const NOT_RECORDED = "[odin-hook] cycle event not recorded:";
const ISO_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const TEST_TIMEOUT = scaled(60_000);

const TMP = mkdtempSync(join(tmpdir(), "odin-s15-")).replaceAll("\\", "/");
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

let count = 0;
/** A fresh repository, switched to `branch` unless it is `main`. */
function repoOn(branch) {
	const dir = initRepo(`${TMP}/r${count++}`);
	if (branch !== "main") git(dir, "switch", "-q", "-c", branch);
	return dir;
}

const commonDir = (dir) =>
	git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
// The legacy single log: the hook no longer writes it (W3c P2), the readers still read it.
const logPath = (dir) => resolve(commonDir(dir), "odin", "cycles.jsonl");

/** The lines the hook wrote: every worktree shard read together, in time order. The
    hook never writes the legacy log. */
function logLines(dir) {
	const common = commonDir(dir);
	expect(existsSync(logPath(dir)), "the hook wrote the legacy log").toBe(false);
	return readAllCycleLogs(common).records.map((rec) => JSON.stringify(rec));
}

function runHook(input, env, cwd) {
	const stdin = typeof input === "string" ? input : JSON.stringify(input);
	const res = spawnSync(process.execPath, [HOOK], {
		input: stdin,
		encoding: "utf-8",
		// The hook's own timeout in hooks.json is 10 seconds.
		timeout: 10_000,
		...(env ? { env } : {}),
		...(cwd ? { cwd } : {}),
	});
	return { status: res.status, stdout: res.stdout ?? "" };
}

function expectSilent(res) {
	expect(res.status).toBe(0);
	expect(res.stdout).toBe("");
}

/** The additionalContext a broken run printed. */
function noteOf(res) {
	expect(res.status).toBe(0);
	expect(res.stdout, "the hook printed no note").not.toBe("");
	const out = JSON.parse(res.stdout);
	expect(out).not.toHaveProperty("decision");
	expect(out.hookSpecificOutput).not.toHaveProperty("permissionDecision");
	return out.hookSpecificOutput;
}

const decisionEvent = (cwd, questions = 2) => ({
	hook_event_name: "PostToolUse",
	tool_name: "AskUserQuestion",
	session_id: "s1",
	cwd,
	tool_input: {
		questions: Array.from({ length: questions }, (_, k) => ({
			question: k === 0 ? "Secret A?" : "Secret B?",
			header: "h",
			options: [{ label: "a" }, { label: "b" }],
		})),
	},
	tool_response: { answers: { "Secret A?": "a" } },
});

function expectTimeWithin(time, start, end) {
	expect(time).toMatch(ISO_UTC);
	const at = Date.parse(time);
	expect(at).toBeGreaterThanOrEqual(start - 1);
	expect(at).toBeLessThanOrEqual(end + 1);
}

describe("S15 cycle-event hook", () => {
	it(
		"records an answered question as a decision line on the branch's shared log",
		() => {
			const repo = repoOn("feat/x");
			expect(existsSync(join(commonDir(repo), "odin"))).toBe(false);
			const start = Date.now();
			expectSilent(runHook(decisionEvent(repo)));
			const end = Date.now();
			const lines = logLines(repo);
			expect(lines).toHaveLength(1);
			expect(lines[0]).not.toContain("Secret A");
			expect(lines[0]).not.toContain("Secret B");
			// W3c P3: the kept answer never holds the question text either.
			const answer = readFileSync(
				join(
					git(repo, "rev-parse", "--absolute-git-dir"),
					"odin",
					"last-answer.json",
				),
				"utf-8",
			);
			expect(answer).not.toContain("Secret A");
			expect(answer).not.toContain("Secret B");
			const rec = JSON.parse(lines[0]);
			expect(Object.keys(rec).sort()).toEqual(
				["branch", "event", "questions", "session", "time", "v"].sort(),
			);
			expect(rec).toMatchObject({
				v: 1,
				branch: "feat/x",
				session: "s1",
				event: "decision",
				questions: 2,
			});
			expectTimeWithin(rec.time, start, end);

			const wt = `${TMP}/wt${count++}`;
			git(repo, "worktree", "add", "-q", "-b", "feat/y", wt);
			expectSilent(runHook(decisionEvent(wt, 1)));
			const both = logLines(repo);
			expect(both).toHaveLength(2);
			expect(JSON.parse(both[1])).toMatchObject({
				branch: "feat/y",
				questions: 1,
			});
			const wtGitDir = git(wt, "rev-parse", "--absolute-git-dir");
			expect(existsSync(join(wtGitDir, "odin", "cycles.jsonl"))).toBe(false);
			// One shard per worktree, both under the shared common dir (W3c P2).
			expect(
				readdirSync(join(commonDir(repo), "odin", "cycles")).sort(),
			).toHaveLength(2);
		},
		TEST_TIMEOUT,
	);

	it(
		"records a subagent start as a dispatch line",
		() => {
			const repo = repoOn("feat/x");
			const base = {
				hook_event_name: "SubagentStart",
				agent_type: "odin:slice-verifier",
				session_id: "s1",
				cwd: repo,
			};
			expectSilent(runHook({ ...base, agent_id: "a1" }));
			expectSilent(runHook(base));
			const lines = logLines(repo);
			expect(lines).toHaveLength(2);
			const [first, second] = lines.map((l) => JSON.parse(l));
			expect(Object.keys(first).sort()).toEqual(
				["agent", "agent_id", "branch", "event", "session", "time", "v"].sort(),
			);
			expect(first).toMatchObject({
				v: 1,
				branch: "feat/x",
				session: "s1",
				event: "dispatch",
				agent: "odin:slice-verifier",
				agent_id: "a1",
			});
			expect(second.agent_id).toBeNull();
		},
		TEST_TIMEOUT,
	);

	it(
		"records odin stage starts and ignores other commands and tools",
		() => {
			const repo = repoOn("feat/x");
			const common = { session_id: "s1", cwd: repo };
			const expansion = (name) => ({
				...common,
				hook_event_name: "UserPromptExpansion",
				expansion_type: "slash_command",
				command_name: name,
				command_args: "secret-args.md S15",
				command_source: "plugin",
				prompt: `/${name} secret-args.md S15`,
			});
			const skill = (name) => ({
				...common,
				hook_event_name: "PostToolUse",
				tool_name: "Skill",
				tool_input: { skill: name, args: "secret-args" },
				tool_response: {},
			});
			expectSilent(runHook(expansion("odin:implement")));
			expectSilent(runHook(skill("odin:validate")));
			for (const other of [
				expansion("vitest"),
				expansion("odin:"),
				skill("simplify"),
				{
					...common,
					hook_event_name: "PostToolUse",
					tool_name: "Bash",
					tool_input: { command: "git status" },
				},
				{ ...common, hook_event_name: "Stop" },
			])
				expectSilent(runHook(other));
			const lines = logLines(repo);
			expect(lines).toHaveLength(2);
			for (const line of lines) expect(line).not.toContain("secret-args");
			const [cmd, sk] = lines.map((l) => JSON.parse(l));
			expect(Object.keys(cmd).sort()).toEqual(
				["branch", "event", "session", "stage", "time", "v", "via"].sort(),
			);
			expect(cmd).toMatchObject({
				event: "stage",
				stage: "implement",
				via: "command",
				branch: "feat/x",
			});
			expect(sk).toMatchObject({
				event: "stage",
				stage: "validate",
				via: "skill",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"stays silent without a repository and reports a broken event or write",
		() => {
			// (a) detached HEAD keeps the line, with no branch.
			const det = repoOn("main");
			git(det, "checkout", "-q", "--detach");
			expectSilent(runHook(decisionEvent(det)));
			const detLines = logLines(det);
			expect(detLines).toHaveLength(1);
			expect(JSON.parse(detLines[0]).branch).toBeNull();

			// (b) a directory that is not a repository: nothing written, nothing said.
			const plain = `${TMP}/plain${count++}`;
			mkdirSync(plain);
			expectSilent(runHook(decisionEvent(plain)));
			expect(readdirSync(plain)).toEqual([]);

			// (c) an event that is not JSON.
			const bad = noteOf(runHook("not json"));
			expect(bad.additionalContext.startsWith(NOT_RECORDED)).toBe(true);
			expect(bad.additionalContext).toContain("not valid JSON");

			// (d) the log folder cannot be created.
			const blocked = repoOn("feat/x");
			writeFileSync(join(commonDir(blocked), "odin"), "x");
			const write = noteOf(runHook(decisionEvent(blocked)));
			expect(write.hookEventName).toBe("PostToolUse");
			expect(write.additionalContext.startsWith(NOT_RECORDED)).toBe(true);
			expect(write.additionalContext).toContain("cannot write");

			// (e) git cannot run.
			const env = Object.fromEntries(
				Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"),
			);
			env.PATH = dirname(process.execPath);
			const noGit = noteOf(runHook(decisionEvent(repoOn("feat/x")), env));
			expect(noGit.additionalContext.startsWith(NOT_RECORDED)).toBe(true);
			expect(noGit.additionalContext).toContain("git could not run");

			// S15 revision 2 (W1): a repository git refuses is broken, not absent.
			const refused = (dir, ...words) => {
				const res = runHook(decisionEvent(dir));
				const note = noteOf(res).additionalContext;
				expect(note.startsWith(NOT_RECORDED)).toBe(true);
				for (const word of words) expect(note).toContain(word);
			};
			// (f) git refuses an unknown repository format.
			const format = repoOn("feat/x");
			git(format, "config", "core.repositoryformatversion", "99");
			refused(format, "git refused", "Expected git repo version");
			expect(existsSync(join(format, ".git", "odin"))).toBe(false);
			// (g) a .git file pointing nowhere.
			const pointer = `${TMP}/ptr${count++}`;
			mkdirSync(pointer);
			writeFileSync(join(pointer, ".git"), `gitdir: ${TMP}/missing-git-dir\n`);
			refused(pointer, "git refused");
			// (h) HEAD git cannot read is not a detached HEAD.
			const head = repoOn("feat/x");
			writeFileSync(join(head, ".git", "HEAD"), "ref: refs/heads/a..b\n");
			refused(head, "git could not read HEAD");
			expect(logLines(head)).toEqual([]);

			// (i) S15 revision 2 (W2): an AskUserQuestion without its questions list.
			const shapeless = repoOn("feat/x");
			const { tool_input: _dropped, ...noInput } = decisionEvent(shapeless);
			const shape = noteOf(runHook(noInput)).additionalContext;
			expect(shape).toContain("AskUserQuestion input has no questions list");
			expect(logLines(shapeless)).toEqual([]);

			// (j) S15 revision 3 (R2-W2): a cwd that does not exist is broken.
			const gone = noteOf(
				runHook(decisionEvent(`${TMP}/no-such-dir-${count++}`)),
			).additionalContext;
			expect(gone.startsWith(NOT_RECORDED)).toBe(true);
			expect(gone).toContain("cwd does not exist");

			// Pin (W5): an internal error says so.
			const internal = noteOf(runHook("null")).additionalContext;
			expect(internal.startsWith(NOT_RECORDED)).toBe(true);
			expect(internal).toContain("internal error");
		},
		TEST_TIMEOUT,
	);
});

/** The environment with a PATH that holds no git. */
function envWithoutGit() {
	const env = Object.fromEntries(
		Object.entries(process.env).filter(([k]) => k.toUpperCase() !== "PATH"),
	);
	env.PATH = dirname(process.execPath);
	return env;
}

// Pins added after mutation run 2 (developer choice "Pins para as lacunas"):
// behavior already built, fixed by tests only. `Expected red: none — pin`.
describe("S15 mutation pins", () => {
	it(
		"pins the hook's edge events",
		() => {
			const repo = repoOn("feat/x");
			const missing = `${TMP}/gone${count++}`;
			// A broken note names the event that fired.
			const sub = noteOf(
				runHook({
					hook_event_name: "SubagentStart",
					agent_type: "x",
					agent_id: "a",
					cwd: missing,
				}),
			);
			expect(sub.hookEventName).toBe("SubagentStart");
			const exp = noteOf(
				runHook({
					hook_event_name: "UserPromptExpansion",
					command_name: "odin:implement",
					cwd: missing,
				}),
			);
			expect(exp.hookEventName).toBe("UserPromptExpansion");
			// A Skill event without input and a non-text command name are no stage.
			expectSilent(
				runHook({
					hook_event_name: "PostToolUse",
					tool_name: "Skill",
					cwd: repo,
				}),
			);
			expectSilent(
				runHook({
					hook_event_name: "UserPromptExpansion",
					command_name: 5,
					cwd: repo,
				}),
			);
			expect(logLines(repo)).toEqual([]);
			// Without `cwd` in the event, the hook's own directory is used.
			const { cwd: _unused, ...noCwd } = decisionEvent(repo);
			expectSilent(runHook(noCwd, undefined, repo));
			expect(logLines(repo)).toHaveLength(1);
		},
		TEST_TIMEOUT,
	);

	it(
		"pins the reader's edge lines and broken calls",
		() => {
			const repo = repoOn("feat/x");
			const path = logPath(repo);
			mkdirSync(dirname(path), { recursive: true });
			const line = (fields) =>
				JSON.stringify({
					v: 1,
					time: "2026-10-06T10:00:00.000Z",
					branch: "feat/x",
					session: "s1",
					...fields,
				});
			writeFileSync(
				path,
				`${[
					"5",
					"[]",
					"null",
					'"s"',
					"{broken",
					"",
					line({ event: "decision", questions: "2" }),
					line({ event: "decision", questions: -1 }),
					line({ event: "decision", questions: 1.5 }),
					line({ event: "decision", questions: 3 }),
					line({ event: "dispatch", agent: "x", agent_id: 7 }),
					line({ event: "dispatch", agent: "x" }),
				].join("\n")}\n`,
			);
			const run = (cwd, args, env) =>
				spawnSync(process.execPath, [READER, ...args], {
					cwd,
					encoding: "utf-8",
					timeout: 20_000,
					...(env ? { env } : {}),
				});
			const ok = run(repo, []);
			expect(ok.status).toBe(0);
			const lines = ok.stdout.split(/\r?\n/).filter(Boolean);
			expect(lines).toContain("decisions: 3");
			expect(lines).toContain("dispatches: 2");
			expect(lines.at(-1)).toBe(`diagnostic: 5 unreadable lines in ${path}`);

			const plain = `${TMP}/plain${count++}`;
			mkdirSync(plain);
			const outside = run(plain, []);
			expect(outside.status).toBe(2);
			expect(outside.stderr).toContain(
				"cycles: broken: not a git repository: ",
			);
			for (const args of [
				["--branch", ""],
				["--branch", "--x"],
			]) {
				const res = run(repo, args);
				expect(res.status).toBe(2);
				expect(res.stderr).toContain("--branch needs a branch name");
			}
			const noGit = run(repo, [], envWithoutGit());
			expect(noGit.status).toBe(2);
			expect(noGit.stderr).toContain("cycles: broken: git could not run");
		},
		TEST_TIMEOUT,
	);
});

describe("S15 git answers", () => {
	// S15 revision 3 (R2-W1, R2-W3): the one owner of reading git's answers.
	it("reads git's repository and HEAD answers", () => {
		const no = (err) => readCommonDir({ status: 128, out: "", err }, "/x");
		expect(
			no(
				"fatal: not a git repository (or any parent up to mount point /mnt)\nStopping at filesystem boundary (GIT_DISCOVERY_ACROSS_FILESYSTEM not set).",
			),
		).toEqual({ outside: true });
		expect(
			no(
				"fatal: not a git repository (or any of the parent directories): .git",
			),
		).toEqual({ outside: true });
		const pointer = no("fatal: not a git repository: /missing");
		expect(pointer.problem).toContain("git refused /x");
		expect(pointer.problem).toContain("/missing");
		expect(readCommonDir({ status: 0, out: "/c", err: "" }, "/x")).toEqual({
			common: "/c",
		});

		expect(
			readHeadBranch({ status: 0, out: "refs/heads/feat/x", err: "" }),
		).toEqual({ branch: "feat/x" });
		expect(
			readHeadBranch({ status: 0, out: "refs/remotes/origin/x", err: "" }),
		).toEqual({ branch: null });
		expect(readHeadBranch({ status: 1, out: "", err: "" })).toEqual({
			branch: null,
		});
		expect(
			readHeadBranch({ status: 128, out: "", err: "fatal: No such ref: HEAD" })
				.problem,
		).toContain("git could not read HEAD: fatal: No such ref: HEAD");
	});
});

describe("S15 hook registration", () => {
	const isCycleEntry = (entry) =>
		entry.hooks.some((h) => h.command.includes("record-cycle-event.mjs"));

	// Hooks registered by later slices, each pinned by its own slice's tests
	// (S17: chain-handoff.test.mjs / chain-contract.test.mjs;
	// S31: chain-handoff.test.mjs / chain-contract.test.mjs; S20: odin-issue.test.mjs /
	// chain-contract.test.mjs).
	const LATER_HOOKS = [
		"chain-handoff-restore.mjs",
		"chain-handoff-retire.mjs",
		"odin-issue-pending.mjs",
	];
	const isLaterEntry = (entry) =>
		entry.hooks.some((h) =>
			LATER_HOOKS.some((name) => h.command.includes(name)),
		);

	/** `hooks` without the cycle-event entries and later slices' entries (and
	    events left empty). */
	function withoutCycleEntries(hooks) {
		const out = {};
		for (const [event, entries] of Object.entries(hooks)) {
			const kept = entries.filter((e) => !isCycleEntry(e) && !isLaterEntry(e));
			if (kept.length > 0) out[event] = kept;
		}
		return out;
	}

	it("registers the cycle-event hook and leaves the other hooks as they were", () => {
		const now = JSON.parse(
			readFileSync(join(ROOT, "hooks", "hooks.json"), "utf-8"),
		).hooks;
		const expected = {
			type: "command",
			command: HOOK_COMMAND,
			timeout: 10,
		};
		for (const [event, matcher] of [
			["PreToolUse", "AskUserQuestion|Agent|Task"],
			// W4e A: the edit tools too, so an edit is recorded as a kind.
			[
				"PostToolUse",
				"AskUserQuestion|Skill|Edit|Write|MultiEdit|NotebookEdit",
			],
			["SubagentStart", ""],
			["SubagentStop", ""],
			["UserPromptExpansion", ""],
		]) {
			const entries = (now[event] ?? []).filter(isCycleEntry);
			expect(entries, event).toHaveLength(1);
			expect(entries[0].matcher, event).toBe(matcher);
			expect(entries[0].hooks, event).toEqual([expected]);
		}
		const base = hooksAt(BASE);
		expect(withoutCycleEntries(withoutAdditions(now))).toEqual(base);
		// The registered matcher read as a full-match regex over the tool name.
		const [post] = now.PostToolUse.filter(isCycleEntry);
		const full = new RegExp(`^(?:${post.matcher})$`);
		expect(
			[
				"AskUserQuestion",
				"Skill",
				"Edit",
				"Write",
				"MultiEdit",
				"NotebookEdit",
			].every((t) => full.test(t)),
		).toBe(true);
		expect(["Bash", "SkillX", "Read", "EditX"].some((t) => full.test(t))).toBe(
			false,
		);
	});
});

describe("S15 cycles reader", () => {
	function runReader(cwd, ...args) {
		const res = spawnSync(process.execPath, [READER, ...args], {
			cwd,
			encoding: "utf-8",
			timeout: 20_000,
		});
		return {
			status: res.status,
			lines: (res.stdout ?? "").split(/\r?\n/).filter(Boolean),
			stdout: res.stdout ?? "",
			stderr: res.stderr ?? "",
		};
	}

	const t = (n) => `2026-10-06T10:0${n}:00.000Z`;
	const rec = (n, branch, fields) =>
		JSON.stringify({ v: 1, time: t(n), branch, session: "s1", ...fields });

	it(
		"summarises one branch's cycle and reports missing and broken logs",
		() => {
			const repo = repoOn("feat/x");
			const path = logPath(repo);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(
				path,
				`${[
					rec(1, "feat/x", {
						event: "stage",
						stage: "implement",
						via: "command",
					}),
					rec(2, "feat/x", { event: "decision", questions: 2 }),
					rec(3, "feat/x", { event: "decision", questions: 1 }),
					rec(4, "feat/y", {
						event: "stage",
						stage: "implement",
						via: "skill",
					}),
					rec(5, "feat/x", { event: "dispatch", agent: "x", agent_id: "a1" }),
					"{broken",
					rec(6, "feat/x", { event: "dispatch", agent: "x", agent_id: "a1" }),
					rec(7, "feat/x", { event: "dispatch", agent: "x", agent_id: "a2" }),
					rec(8, "feat/x", { event: "dispatch", agent: "x", agent_id: null }),
					rec(9, "feat/x", {
						event: "stage",
						stage: "deep-review",
						via: "skill",
					}),
				].join("\n")}\n`,
			);

			const x = runReader(repo, "--branch", "feat/x");
			expect(x.status).toBe(0);
			expect(x.lines).toEqual([
				"cycles: feat/x",
				`log: ${path}`,
				`stage: ${t(1)} implement (8m 00s)`,
				`stage: ${t(9)} deep-review (0s)`,
				"decisions: 3",
				"dispatches: 3",
				"waiting: not recorded (2 asks without time)",
				// a1 started twice before any finish: its first start never finished (S5a-6).
				"agents without finish: 4",
				`first: ${t(1)}`,
				`last: ${t(9)}`,
				`diagnostic: 1 unreadable line in ${path}`,
			]);

			const wt = `${TMP}/wt${count++}`;
			git(repo, "worktree", "add", "-q", "-b", "feat/y", wt);
			const y = runReader(wt);
			expect(y.status).toBe(0);
			expect(y.lines).toEqual([
				"cycles: feat/y",
				`log: ${path}`,
				`stage: ${t(4)} implement (0s)`,
				"decisions: 0",
				"dispatches: 0",
				"waiting: none",
				`first: ${t(4)}`,
				`last: ${t(4)}`,
				`diagnostic: 1 unreadable line in ${path}`,
			]);

			const z = runReader(repo, "--branch", "feat/z");
			expect(z.status).toBe(0);
			expect(z.lines.slice(0, 2)).toEqual(["cycles: feat/z", "records: none"]);

			const empty = runReader(repoOn("main"));
			expect(empty.status).toBe(0);
			expect(empty.lines).toEqual(["cycles: main", "records: none"]);

			// Pin (W5): a detached HEAD reads the lines written with no branch.
			const det = repoOn("main");
			git(det, "checkout", "-q", "--detach");
			const detLog = logPath(det);
			mkdirSync(dirname(detLog), { recursive: true });
			writeFileSync(
				detLog,
				`${[
					rec(1, null, { event: "decision", questions: 2 }),
					rec(2, "main", { event: "decision", questions: 5 }),
				].join("\n")}\n`,
			);
			for (const args of [[], ["--branch", "(detached)"]]) {
				const d = runReader(det, ...args);
				expect(d.status).toBe(0);
				expect(d.lines[0]).toBe("cycles: (detached)");
				expect(d.lines).toContain("decisions: 2");
			}

			const plain = `${TMP}/plain${count++}`;
			mkdirSync(plain);
			// S15 revision 2 (W1): refused repositories, unreadable HEAD and a log
			// folder that is not a folder are broken, not empty.
			const format = repoOn("feat/x");
			git(format, "config", "core.repositoryformatversion", "99");
			const head = repoOn("feat/x");
			writeFileSync(join(head, ".git", "HEAD"), "ref: refs/heads/a..b\n");
			const fileFolder = repoOn("feat/x");
			writeFileSync(join(commonDir(fileFolder), "odin"), "x");
			for (const [cwd, args, word] of [
				[plain, [], "git"],
				[repo, ["--branch"], "--branch"],
				[repo, ["--frob"], "--frob"],
				[format, [], "git refused"],
				[head, [], "git could not read HEAD"],
				[fileFolder, [], "log folder is not a folder"],
			]) {
				const res = runReader(cwd, ...args);
				expect(res.status, word).toBe(2);
				expect(res.stdout, word).toBe("");
				expect(res.stderr.startsWith("cycles: broken: "), word).toBe(true);
				expect(res.stderr, word).toContain(word);
			}
		},
		TEST_TIMEOUT,
	);

	it(
		"cycles --archive moves one branch's lines to the archive",
		() => {
			const repo = repoOn("main");
			const log = logPath(repo);
			const archive = resolve(commonDir(repo), "odin", "cycles-archive.jsonl");
			const [l0, l1, l2, l4] = [
				rec(0, "feat/x", { event: "stage", stage: "old" }),
				rec(1, "feat/x", { event: "stage", stage: "implement" }),
				rec(2, "main", { event: "stage", stage: "discover" }),
				rec(4, "feat/x", { event: "decision", questions: 1 }),
			];
			const l3 = "not json";
			mkdirSync(dirname(log), { recursive: true });
			writeFileSync(log, `${[l1, l2, l3, l4].join("\n")}\n`);
			writeFileSync(archive, `${l0}\n`);
			const archivePath = archive.replaceAll("\\", "/");
			const first = runReader(repo, "--archive", "--branch", "feat/x");
			expect(first.stderr).toBe("");
			expect(first.status).toBe(0);
			expect(first.stdout.replaceAll("\\", "/")).toBe(
				`archived: 2 line(s) of feat/x to ${archivePath}\n`,
			);
			expect(readFileSync(log, "utf-8")).toBe(`${l2}\n${l3}\n`);
			expect(readFileSync(archive, "utf-8")).toBe(`${l0}\n${l1}\n${l4}\n`);

			const again = runReader(repo, "--archive", "--branch", "feat/x");
			expect(again.stdout.replaceAll("\\", "/")).toBe(
				`archived: 0 line(s) of feat/x to ${archivePath}\n`,
			);
			expect(readFileSync(log, "utf-8")).toBe(`${l2}\n${l3}\n`);
			expect(readFileSync(archive, "utf-8")).toBe(`${l0}\n${l1}\n${l4}\n`);

			const alone = runReader(repo, "--archive");
			expect(alone).toMatchObject({
				status: 2,
				stdout: "",
				stderr: "cycles: broken: --archive needs --branch\n",
			});

			const empty = repoOn("main");
			const none = runReader(empty, "--archive", "--branch", "feat/x");
			expect(none.status).toBe(0);
			expect(none.stdout).toMatch(/^archived: 0 line\(s\) of feat\/x to /);
			expect(existsSync(logPath(empty))).toBe(false);
			expect(
				existsSync(resolve(commonDir(empty), "odin", "cycles-archive.jsonl")),
			).toBe(false);
		},
		TEST_TIMEOUT,
	);
});

// Cycle timing: how long each stage, each agent and each wait for the developer
// took, so odin's speed is measured before it is tuned.
describe("cycle timing", () => {
	it(
		"records a finished subagent and how long an answer took",
		() => {
			const repo = repoOn("feat/x");
			expectSilent(
				runHook({
					hook_event_name: "SubagentStop",
					agent_type: "odin:slice-verifier",
					agent_id: "a1",
					session_id: "s1",
					cwd: repo,
					last_assistant_message: "secret report",
				}),
			);
			// The wait runs from the question's PreToolUse to its PostToolUse.
			const ask = { ...decisionEvent(repo, 1), tool_use_id: "toolu_1" };
			expectSilent(runHook({ ...ask, hook_event_name: "PreToolUse" }));
			const askFile = join(dirname(logPath(repo)), "asks", "toolu_1.json");
			expect(existsSync(askFile)).toBe(true);
			writeFileSync(askFile, JSON.stringify({ at: Date.now() - 4200 }));
			expectSilent(runHook(ask));
			expect(existsSync(askFile)).toBe(false);
			// No stored ask time: no wait, whatever the tool reports as its own run
			// time (duration_ms is the tool's time, not the developer's).
			expectSilent(runHook(ask));
			expectSilent(runHook({ ...decisionEvent(repo, 1), duration_ms: 4200 }));
			expectSilent(runHook(decisionEvent(repo, 1)));
			writeFileSync(
				join(dirname(askFile), "toolu_2.json"),
				JSON.stringify({ at: "soon" }),
			);
			expectSilent(runHook({ ...ask, tool_use_id: "toolu_2" }));
			const lines = logLines(repo);
			expect(lines).toHaveLength(6);
			expect(lines[0]).not.toContain("secret report");
			const [done, timed, ...untimed] = lines.map((l) => JSON.parse(l));
			expect(Object.keys(done).sort()).toEqual(
				["agent", "agent_id", "branch", "event", "session", "time", "v"].sort(),
			);
			expect(done).toMatchObject({
				event: "agent-done",
				agent: "odin:slice-verifier",
				agent_id: "a1",
			});
			expect(timed).toMatchObject({ event: "decision", questions: 1 });
			expect(timed.wait_ms).toBeGreaterThanOrEqual(4200);
			expect(timed.wait_ms).toBeLessThan(4200 + TEST_TIMEOUT);
			for (const rec of untimed) expect(rec).not.toHaveProperty("wait_ms");

			const broken = noteOf(
				runHook({
					hook_event_name: "SubagentStop",
					agent_type: "x",
					agent_id: "a",
					cwd: `${TMP}/gone${count++}`,
				}),
			);
			expect(broken.hookEventName).toBe("SubagentStop");
			expect(broken.additionalContext.startsWith(NOT_RECORDED)).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"records an empty agent name as unknown on SubagentStart and stores ask times only for questions",
		() => {
			const repo = repoOn("feat/x");
			expectSilent(
				runHook({
					hook_event_name: "SubagentStart",
					agent_type: "",
					agent_id: "a2",
					cwd: repo,
				}),
			);
			const [started] = logLines(repo).map((l) => JSON.parse(l));
			expect(started).toMatchObject({ event: "dispatch", agent: null });

			const asks = join(dirname(logPath(repo)), "asks");
			expectSilent(
				runHook({
					hook_event_name: "PreToolUse",
					tool_name: "Bash",
					tool_use_id: "toolu_b",
					cwd: repo,
				}),
			);
			expect(existsSync(asks)).toBe(false);
			// A question without an id cannot be timed: that is said, not hidden.
			const untimed = noteOf(
				runHook({
					...decisionEvent(repo, 1),
					hook_event_name: "PreToolUse",
				}),
			);
			expect(untimed.hookEventName).toBe("PreToolUse");
			expect(untimed.additionalContext).toBe(
				`${NOT_RECORDED} AskUserQuestion event has no tool_use_id`,
			);
			expect(logLines(repo)).toHaveLength(1);
		},
		TEST_TIMEOUT,
	);

	it(
		"ignores SubagentStop with empty or missing agent_type while keeping named SubagentStop (#9)",
		() => {
			const repo = repoOn("feat/x");
			expectSilent(
				runHook({
					hook_event_name: "SubagentStop",
					agent_type: "",
					agent_id: "eph1",
					cwd: repo,
				}),
			);
			expectSilent(
				runHook({
					hook_event_name: "SubagentStop",
					agent_id: "eph2",
					cwd: repo,
				}),
			);
			expect(logLines(repo)).toHaveLength(0);

			expectSilent(
				runHook({
					hook_event_name: "SubagentStop",
					agent_type: "odin:slice-verifier",
					agent_id: "a3",
					cwd: repo,
				}),
			);
			const lines = logLines(repo).map((l) => JSON.parse(l));
			expect(lines).toHaveLength(1);
			expect(lines[0]).toMatchObject({
				event: "agent-done",
				agent: "odin:slice-verifier",
				agent_id: "a3",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"stores the ask time first; clearing ended asks skips files that cannot be read and never goes by age",
		() => {
			const repo = repoOn("feat/x");
			const asks = join(dirname(logPath(repo)), "asks");
			mkdirSync(asks, { recursive: true });
			const old = join(asks, "toolu_old.json");
			writeFileSync(old, JSON.stringify({ at: 1 }));
			const longAgo = new Date("2020-01-01T00:00:00Z");
			utimesSync(old, longAgo, longAgo);
			// A link to a missing target fails a read with ENOENT, like a file another
			// worktree's PostToolUse removed between listing and reading.
			symlinkSync(join(asks, "gone"), join(asks, "vanished.json"), "junction");
			const fresh = join(asks, "toolu_fresh.json");
			writeFileSync(fresh, JSON.stringify({ at: Date.now() }));
			expectSilent(
				runHook({
					...decisionEvent(repo, 1),
					hook_event_name: "PreToolUse",
					tool_use_id: "toolu_now",
				}),
			);
			expect(existsSync(join(asks, "toolu_now.json"))).toBe(true);
			expect(existsSync(old)).toBe(true);
			expect(existsSync(fresh)).toBe(true);
		},
		TEST_TIMEOUT,
	);

	it(
		"records each dispatch's brief size, never its text",
		() => {
			const repo = repoOn("feat/x");
			const prompt = "Review slice S1 — secret brief ✓";
			for (const tool of ["Agent", "Task"])
				expectSilent(
					runHook({
						hook_event_name: "PreToolUse",
						tool_name: tool,
						tool_input: { subagent_type: "odin:slice-verifier", prompt },
						cwd: repo,
					}),
				);
			expectSilent(
				runHook({
					hook_event_name: "PreToolUse",
					tool_name: "Agent",
					tool_input: { prompt: "x" },
					cwd: repo,
				}),
			);
			const lines = logLines(repo);
			expect(lines.join("\n")).not.toContain("secret brief");
			const [agent, task, unnamed] = lines.map((l) => JSON.parse(l));
			const bytes = Buffer.byteLength(prompt, "utf8");
			expect(bytes).toBeGreaterThan(prompt.length); // the ✓ and — are multi-byte
			for (const rec of [agent, task])
				expect(rec).toMatchObject({
					event: "brief",
					agent: "odin:slice-verifier",
					brief_bytes: bytes,
				});
			expect(unnamed).toMatchObject({
				event: "brief",
				agent: null,
				brief_bytes: 1,
			});
			// A dispatch with no prompt text is a changed tool shape: said, not dropped.
			const missing = noteOf(
				runHook({
					hook_event_name: "PreToolUse",
					tool_name: "Agent",
					tool_input: {},
					cwd: repo,
				}),
			);
			expect(missing.additionalContext).toBe(
				`${NOT_RECORDED} Agent input has no prompt text`,
			);
			expect(logLines(repo)).toHaveLength(3);
		},
		TEST_TIMEOUT,
	);

	it(
		"reports brief sizes per agent: count, median and largest",
		() => {
			const repo = repoOn("feat/x");
			const path = logPath(repo);
			mkdirSync(dirname(path), { recursive: true });
			const brief = (n, agent, bytes) =>
				JSON.stringify({
					v: 1,
					time: `2026-10-06T10:0${n}:00.000Z`,
					branch: "feat/x",
					session: "s1",
					event: "brief",
					agent,
					brief_bytes: bytes,
				});
			writeFileSync(
				path,
				`${[
					brief(0, "odin:slice-verifier", 100),
					brief(1, "odin:slice-verifier", 5000),
					brief(2, "odin:slice-verifier", 2048),
					brief(3, "odin:diff-auditor", 10),
					brief(4, "odin:diff-auditor", 21),
					brief(5, null, 2 * 1024 * 1024),
					brief(6, "odin:diff-auditor", "x"),
					brief(7, "odin:diff-auditor", -1),
				].join("\n")}\n`,
			);
			const res = spawnSync(process.execPath, [READER], {
				cwd: repo,
				encoding: "utf-8",
				timeout: 20_000,
			});
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			const lines = res.stdout.split(/\r?\n/).filter(Boolean);
			expect(lines.filter((l) => l.startsWith("brief"))).toEqual([
				"brief-size: (no type) 1 brief median 2.0 MB max 2.0 MB",
				"brief-size: odin:slice-verifier 3 briefs median 2.0 KB max 4.9 KB",
				"brief-size: odin:diff-auditor 2 briefs median 16 B max 21 B",
				"briefs without size: 2",
			]);
			// The brief lines sit after the agent lines, before first/last.
			expect(lines.at(-3)).toBe("briefs without size: 2");
		},
		TEST_TIMEOUT,
	);

	it(
		"sums stage, agent and waiting time for one branch",
		() => {
			const repo = repoOn("feat/x");
			const path = logPath(repo);
			mkdirSync(dirname(path), { recursive: true });
			const at = (iso, fields) =>
				JSON.stringify({
					v: 1,
					time: iso,
					branch: "feat/x",
					session: "s1",
					...fields,
				});
			const start = (iso, agent, id) =>
				at(iso, { event: "dispatch", agent, agent_id: id });
			const done = (iso, agent, id) =>
				at(iso, { event: "agent-done", agent, agent_id: id });
			writeFileSync(
				path,
				`${[
					at("2026-10-06T10:00:00.000Z", {
						event: "stage",
						stage: "research",
						via: "command",
					}),
					start("2026-10-06T10:00:10.000Z", "odin:codebase-locator", "a1"),
					start("2026-10-06T10:00:10.000Z", "odin:codebase-locator", "a2"),
					done("2026-10-06T10:01:40.000Z", "odin:codebase-locator", "a1"),
					done("2026-10-06T10:00:40.000Z", "odin:codebase-locator", "a2"),
					at("2026-10-06T10:02:00.000Z", {
						event: "decision",
						questions: 1,
						wait_ms: 125_000,
					}),
					at("2026-10-06T10:05:00.000Z", { event: "decision", questions: 2 }),
					at("2026-10-06T11:10:00.000Z", {
						event: "stage",
						stage: "implement",
						via: "skill",
					}),
					start("2026-10-06T11:10:00.000Z", "odin:slice-verifier", "v1"),
					done("2026-10-06T11:20:00.000Z", "odin:slice-verifier", "v1"),
					// A resumed agent: its time runs from the latest start.
					start("2026-10-06T11:30:00.000Z", "odin:slice-verifier", "v1"),
					done("2026-10-06T11:35:00.000Z", "odin:slice-verifier", "v1"),
					at("2026-10-06T11:40:00.000Z", {
						event: "decision",
						questions: 1,
						wait_ms: 5_000,
					}),
					start("2026-10-06T11:41:00.000Z", "odin:diff-auditor", "open"),
					done("2026-10-06T11:42:00.000Z", "odin:diff-auditor", "orphan"),
					done("2026-10-06T11:42:00.000Z", "odin:diff-auditor", null),
					done("2026-10-06T11:42:00.000Z", null, "ephemeral"),
				].join("\n")}\n`,
			);
			const res = spawnSync(process.execPath, [READER], {
				cwd: repo,
				encoding: "utf-8",
				timeout: 20_000,
			});
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(res.stdout.split(/\r?\n/).filter(Boolean)).toEqual([
				"cycles: feat/x",
				`log: ${path}`,
				"stage: 2026-10-06T10:00:00.000Z research (1h 10m)",
				"stage: 2026-10-06T11:10:00.000Z implement (32m 00s)",
				"decisions: 4",
				"dispatches: 4",
				"waiting: 2m 10s over 2 asks (1 ask without time)",
				"agent-time: odin:slice-verifier 2 runs 15m 00s",
				"agent-time: odin:codebase-locator 2 runs 2m 00s",
				"agents without finish: 1",
				"diagnostic: 2 agent finishes without a start",
				"first: 2026-10-06T10:00:00.000Z",
				"last: 2026-10-06T11:42:00.000Z",
			]);
		},
		TEST_TIMEOUT,
	);
});
