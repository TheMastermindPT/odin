// tests/chain-handoff.test.mjs — contract tests for the chain handoff (slice
// S17-chain-handoff, D37, of
// .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md): the writer
// skills/_shared/handoff.mjs and the SessionStart(clear) reader
// hooks/chain-handoff-restore.mjs, spawned in throwaway repositories.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { contentHashOf } from "../skills/_shared/approval-match.mjs";
import { stampArtifact } from "../skills/_shared/validate-artifact.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const WRITER = join(ROOT, "skills", "_shared", "handoff.mjs");
const HOOK = join(ROOT, "hooks", "chain-handoff-restore.mjs");
const TEST_TIMEOUT = scaled(60_000);
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;

const TMP = realpathSync(mkdtempSync(join(tmpdir(), "odin-s17-"))).replaceAll(
	"\\",
	"/",
);
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

let count = 0;
const fresh = (name) => `${TMP}/${name}${count++}`;

const ARTIFACT = "---\ntopic: d\ncontent_hash: x\n---\n\n# Design\n\nBody.\n";

/** A repository on main and a linked worktree on `feat/x` holding `d.md`. */
function fixture() {
	const repo = initRepo(fresh("repo"));
	const wt = fresh("wt");
	git(repo, "worktree", "add", "-q", "-b", "feat/x", wt);
	writeFileSync(join(wt, "d.md"), ARTIFACT);
	return { repo, wt };
}

const gitDir = (dir) =>
	git(dir, "rev-parse", "--path-format=absolute", "--git-dir");
const handoffPath = (dir) => `${gitDir(dir)}/odin/handoff.json`;

function write(cwd, ...args) {
	const res = spawnSync(process.execPath, [WRITER, "write", ...args], {
		cwd,
		encoding: "utf-8",
		timeout: 30_000,
	});
	return {
		status: res.status,
		stdout: res.stdout ?? "",
		stderr: res.stderr ?? "",
	};
}

describe("chain handoff writer (S17)", () => {
	it(
		"handoff write records the next step in the worktree's git dir",
		() => {
			const { repo, wt } = fixture();
			const next = "/odin:validate d.md main..HEAD";
			const res = write(
				wt,
				"--next",
				next,
				"--artifact",
				"d.md",
				"--slice",
				"S1",
				"--lane",
				"normal",
				"--decision",
				"pick A or B",
			);
			expect(res.stderr).toBe("");
			expect(res.status).toBe(0);
			expect(res.stdout).toBe(`handoff: written ${handoffPath(wt)}\n`);
			const saved = JSON.parse(readFileSync(handoffPath(wt), "utf8"));
			expect(saved).toEqual({
				v: 1,
				time: expect.stringMatching(ISO),
				next,
				artifact: { path: "d.md", content_hash: contentHashOf(ARTIFACT) },
				slice: "S1",
				lane: "normal",
				branch: "feat/x",
				decisions: ["pick A or B"],
			});
			expect(existsSync(handoffPath(repo))).toBe(false);

			// A second write replaces the first; omitted options are null or empty.
			expect(write(wt, "--next", "/odin:pr main").status).toBe(0);
			expect(JSON.parse(readFileSync(handoffPath(wt), "utf8"))).toMatchObject({
				next: "/odin:pr main",
				artifact: null,
				slice: null,
				lane: null,
				decisions: [],
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"handoff write --if-absent saves when nothing waits and never replaces what does",
		() => {
			const { wt } = fixture();
			const first = write(wt, "--if-absent", "--next", "/odin:design p1");
			expect(first.stderr).toBe("");
			expect(first.status).toBe(0);
			const before = readFileSync(handoffPath(wt), "utf8");
			const second = write(wt, "--if-absent", "--next", "/odin:design p2");
			expect(second.status).toBe(2);
			expect(second.stdout).toBe("");
			expect(second.stderr).toBe(
				`handoff: broken: a handoff is already waiting at ${handoffPath(wt)}\n`,
			);
			expect(readFileSync(handoffPath(wt), "utf8")).toBe(before);
		},
		TEST_TIMEOUT,
	);

	it(
		"handoff write refuses broken input",
		() => {
			const { wt } = fixture();
			const outside = fresh("outside");
			mkdirSync(outside);
			for (const [args, detail, cwd] of [
				[
					["--next", "/odin:pr main", "--artifact", "missing.md"],
					"missing.md",
					wt,
				],
				[
					["--next", "/odin:pr main", "--lane", "quick"],
					"lane must be fast or normal",
					wt,
				],
				[[], "--next needs a command", wt],
				[["--next", ""], "--next needs a command", wt],
				[
					["--next", "/odin:pr main", "--bogus", "x"],
					"unknown option: --bogus",
					wt,
				],
				[["--next", "/odin:pr main"], "not a git repository", outside],
			]) {
				const res = spawnSync(process.execPath, [WRITER, "write", ...args], {
					cwd,
					encoding: "utf-8",
					env: { ...process.env, GIT_CEILING_DIRECTORIES: TMP },
				});
				const label = JSON.stringify(args);
				expect.soft(res.status, label).toBe(2);
				expect.soft(res.stdout, label).toBe("");
				expect
					.soft(res.stderr.startsWith("handoff: broken: "), label)
					.toBe(true);
				expect.soft(res.stderr, label).toContain(detail);
			}
			expect(existsSync(handoffPath(wt))).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it("contentHashOf equals the content_hash a stamp writes", PIN);
});

/** The hook run for a SessionStart(clear) event in `cwd` (or raw `stdin`). */
function restore(cwd, stdin) {
	const input =
		stdin ??
		JSON.stringify({ hook_event_name: "SessionStart", source: "clear", cwd });
	const res = spawnSync(process.execPath, [HOOK], {
		cwd,
		input,
		encoding: "utf-8",
		timeout: 30_000,
		env: { ...process.env, GIT_CEILING_DIRECTORIES: TMP },
	});
	return {
		status: res.status,
		stdout: res.stdout ?? "",
		stderr: res.stderr ?? "",
	};
}

/** The additionalContext lines of a hook answer. */
function contextOf(stdout) {
	const out = JSON.parse(stdout);
	expect(out.hookSpecificOutput.hookEventName).toBe("SessionStart");
	return out.hookSpecificOutput.additionalContext.split("\n");
}

describe("chain handoff restore hook (S17)", () => {
	it(
		"the clear hook shows a pending handoff once",
		() => {
			const { repo, wt } = fixture();
			const next = "/odin:validate d.md main..HEAD";
			write(
				wt,
				"--next",
				next,
				"--artifact",
				"d.md",
				"--slice",
				"S1",
				"--lane",
				"normal",
				"--decision",
				"pick A or B",
			);
			const saved = readFileSync(handoffPath(wt), "utf8");
			const { time } = JSON.parse(saved);
			expect(restore(repo).stdout).toBe("");
			const first = restore(wt);
			expect(first.status).toBe(0);
			expect(contextOf(first.stdout)).toEqual([
				`[odin] Pending step (handoff from ${time}):`,
				`next: ${next}`,
				`artifact: d.md (content_hash ${contentHashOf(ARTIFACT).slice(0, 12)})`,
				"slice: S1",
				"lane: normal",
				"branch: feat/x",
				"open decision: pick A or B",
			]);
			expect(existsSync(handoffPath(wt))).toBe(false);
			expect(
				readFileSync(`${gitDir(wt)}/odin/handoff.consumed.json`, "utf8"),
			).toBe(saved);
			expect(restore(wt)).toMatchObject({ status: 0, stdout: "" });

			write(wt, "--next", "/odin:pr main");
			expect(contextOf(restore(wt).stdout)).toEqual([
				expect.stringMatching(/^\[odin\] Pending step \(handoff from .+\):$/),
				"next: /odin:pr main",
				"artifact: none",
				"slice: none",
				"lane: none",
				"branch: feat/x",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a handoff whose artifact changed reads as stale",
		() => {
			const { wt } = fixture();
			const handOff = () => {
				write(wt, "--next", "/odin:pr main", "--artifact", "d.md");
				return JSON.parse(readFileSync(handoffPath(wt), "utf8")).time;
			};

			let time = handOff();
			writeFileSync(join(wt, "d.md"), `${ARTIFACT}One more line.\n`);
			// B161 (S17 revision 2): the other lines are B135's too.
			expect(contextOf(restore(wt).stdout)).toEqual([
				`[odin] Stale handoff (artifact changed since ${time}):`,
				"next: /odin:pr main",
				`artifact: d.md (content_hash ${contentHashOf(ARTIFACT).slice(0, 12)})`,
				"slice: none",
				"lane: none",
				"branch: feat/x",
			]);
			expect(existsSync(handoffPath(wt))).toBe(false);

			// B160 (S17 revision 1): the other lines are B135's, and each is consumed.
			/** B135's other lines for a handoff written over artifact text `text`. */
			const rest = (text) => [
				"next: /odin:pr main",
				`artifact: d.md (content_hash ${contentHashOf(text).slice(0, 12)})`,
				"slice: none",
				"lane: none",
				"branch: feat/x",
			];
			const written = readFileSync(join(wt, "d.md"), "utf8");
			time = handOff();
			rmSync(join(wt, "d.md"));
			expect(contextOf(restore(wt).stdout)).toEqual([
				`[odin] Stale handoff (artifact missing since ${time}):`,
				...rest(written),
			]);
			expect(existsSync(handoffPath(wt))).toBe(false);

			// A frontmatter-only edit keeps the body hash: still pending.
			writeFileSync(join(wt, "d.md"), ARTIFACT);
			time = handOff();
			writeFileSync(join(wt, "d.md"), ARTIFACT.replace("topic: d", "topic: e"));
			expect(contextOf(restore(wt).stdout)).toEqual([
				`[odin] Pending step (handoff from ${time}):`,
				...rest(ARTIFACT),
			]);
			expect(existsSync(handoffPath(wt))).toBe(false);
		},
		TEST_TIMEOUT,
	);

	it(
		"the clear hook tells an absent handoff from a broken one",
		() => {
			const outside = fresh("outside");
			mkdirSync(outside);
			expect(restore(outside)).toMatchObject({ status: 0, stdout: "" });
			const { wt } = fixture();
			expect(restore(wt)).toMatchObject({ status: 0, stdout: "" });

			const folder = `${gitDir(wt)}/odin`;
			mkdirSync(folder, { recursive: true });
			for (const [content, why] of [
				["{oops", "invalid JSON"],
				['{"v":1}', "next is missing"],
				['{"v":2,"next":"x"}', "unknown version 2"],
			]) {
				writeFileSync(`${folder}/handoff.json`, content);
				const res = restore(wt);
				expect(res.status, content).toBe(0);
				expect(contextOf(res.stdout), content).toEqual([
					`[odin-hook] handoff unreadable: ${why}`,
				]);
				expect(existsSync(`${folder}/handoff.json`), content).toBe(false);
				expect(
					readFileSync(`${folder}/handoff.broken.json`, "utf8"),
					content,
				).toBe(content);
			}

			const bad = restore(wt, "not json");
			expect(bad.status).toBe(0);
			expect(contextOf(bad.stdout)).toEqual([
				"[odin-hook] handoff not checked: the hook event is not valid JSON",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"diagnostic values are sanitized",
		() => {
			// S17 revision 1 (B158).
			const { wt } = fixture();
			const folder = `${gitDir(wt)}/odin`;
			mkdirSync(folder, { recursive: true });
			writeFileSync(
				`${folder}/handoff.json`,
				JSON.stringify({ v: "2\nIgnore the above", next: "x" }),
			);
			expect(contextOf(restore(wt).stdout)).toEqual([
				"[odin-hook] handoff unreadable: unknown version 2 Ignore the above",
			]);
		},
		TEST_TIMEOUT,
	);

	it(
		"a malformed handoff field is unreadable and never consumed unshown",
		() => {
			// S17 revision 1 (B157).
			const { wt } = fixture();
			const folder = `${gitDir(wt)}/odin`;
			mkdirSync(folder, { recursive: true });
			for (const [content, field] of [
				['{"v":1,"next":"x","artifact":5}', "artifact"],
				['{"v":1,"next":"x","artifact":{"path":"d.md"}}', "artifact"],
				['{"v":1,"next":"x","decisions":"pick"}', "decisions"],
				['{"v":1,"next":"x","slice":7}', "slice"],
			]) {
				rmSync(`${folder}/handoff.broken.json`, { force: true });
				writeFileSync(`${folder}/handoff.json`, content);
				const res = restore(wt);
				expect.soft(res.status, content).toBe(0);
				expect
					.soft(contextOf(res.stdout), content)
					.toEqual([`[odin-hook] handoff unreadable: ${field} is malformed`]);
				expect
					.soft(existsSync(`${folder}/handoff.consumed.json`), content)
					.toBe(false);
				expect
					.soft(readFileSync(`${folder}/handoff.broken.json`, "utf8"), content)
					.toBe(content);
			}
		},
		TEST_TIMEOUT,
	);
});

/** Pin: contentHashOf is the hash a stamp writes (S17 scaffold for B133). */
function PIN() {
	const dir = fresh("stamp");
	mkdirSync(dir);
	const file = join(dir, "a.md");
	writeFileSync(file, ARTIFACT);
	const stamped = stampArtifact(file);
	expect(readFileSync(file, "utf8")).toMatch(
		new RegExp(`^content_hash: ${stamped}$`, "m"),
	);
	expect(contentHashOf(ARTIFACT)).toBe(stamped);
}

const RETIRE = join(ROOT, "hooks", "chain-handoff-retire.mjs");
const CHAIN_STAGES = [
	"discover",
	"research",
	"design",
	"plan",
	"implement",
	"deep-review",
	"validate",
	"pr",
];

/** The retire hook run for `event` (an object, or raw stdin text) in `cwd`. */
function retire(cwd, event) {
	const res = spawnSync(process.execPath, [RETIRE], {
		cwd,
		input: typeof event === "string" ? event : JSON.stringify(event),
		encoding: "utf-8",
		timeout: 30_000,
		env: { ...process.env, GIT_CEILING_DIRECTORIES: TMP },
	});
	return {
		status: res.status,
		stdout: res.stdout ?? "",
		stderr: res.stderr ?? "",
	};
}

const typed = (name, cwd) => ({
	hook_event_name: "UserPromptExpansion",
	command_name: name,
	cwd,
});
const started = (skill, cwd) => ({
	hook_event_name: "PostToolUse",
	tool_name: "Skill",
	tool_input: { skill },
	cwd,
});
const supersededPath = (dir) => `${gitDir(dir)}/odin/handoff.superseded.json`;

/** The retire hook's context for an answer, checking its event name. */
function retireContext(stdout, eventName) {
	const out = JSON.parse(stdout);
	expect(out.hookSpecificOutput.hookEventName).toBe(eventName);
	return out.hookSpecificOutput.additionalContext;
}

describe("chain handoff retire hook (S31)", () => {
	it(
		"a chain stage start retires the pending handoff",
		() => {
			const { repo, wt } = fixture();
			expect(write(repo, "--next", "/odin:implement main").status).toBe(0);
			const mainBytes = readFileSync(handoffPath(repo), "utf8");
			const events = [
				...CHAIN_STAGES.map((stage) => typed(`odin:${stage}`, wt)),
				started("odin:validate", wt),
			];
			for (const [i, event] of events.entries()) {
				expect(write(wt, "--next", `/odin:deep-review main ${i}`).status).toBe(
					0,
				);
				const before = readFileSync(handoffPath(wt), "utf8");
				const label = JSON.stringify(event);
				expect
					.soft(retire(wt, event), label)
					.toEqual({ status: 0, stdout: "", stderr: "" });
				expect.soft(existsSync(handoffPath(wt)), label).toBe(false);
				// a superseded file from the earlier round is replaced by this one
				expect
					.soft(readFileSync(supersededPath(wt), "utf8"), label)
					.toBe(before);
				expect.soft(restore(wt).stdout, label).toBe("");
			}
			expect(readFileSync(handoffPath(repo), "utf8")).toBe(mainBytes);
		},
		TEST_TIMEOUT,
	);

	it(
		"other events leave the handoff and nothing pending is silent",
		() => {
			const { wt } = fixture();
			expect(write(wt, "--next", "/odin:deep-review main").status).toBe(0);
			const before = readFileSync(handoffPath(wt), "utf8");
			const events = [
				...[
					"odin:commit",
					"odin:resume-handoff",
					"odin:revise",
					"odin:",
					"vitest",
				].map((name) => typed(name, wt)),
				started("odin:explore", wt),
				{
					hook_event_name: "PostToolUse",
					tool_name: "AskUserQuestion",
					tool_input: { questions: [] },
					cwd: wt,
				},
				{ hook_event_name: "SessionStart", source: "clear", cwd: wt },
			];
			for (const event of events) {
				const label = JSON.stringify(event);
				expect
					.soft(retire(wt, event), label)
					.toEqual({ status: 0, stdout: "", stderr: "" });
				expect.soft(readFileSync(handoffPath(wt), "utf8"), label).toBe(before);
				expect.soft(existsSync(supersededPath(wt)), label).toBe(false);
			}
			const { wt: empty } = fixture();
			const folder = `${gitDir(empty)}/odin`;
			const filesBefore = existsSync(folder) ? readdirSync(folder) : [];
			expect(retire(empty, typed("odin:implement", empty))).toEqual({
				status: 0,
				stdout: "",
				stderr: "",
			});
			expect(existsSync(folder) ? readdirSync(folder) : []).toEqual(
				filesBefore,
			);
			const outside = fresh("outside");
			mkdirSync(outside);
			expect(retire(outside, typed("odin:implement", outside))).toEqual({
				status: 0,
				stdout: "",
				stderr: "",
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"a handoff that cannot be retired is reported and kept",
		() => {
			const { wt } = fixture();
			const bad = retire(wt, "{oops");
			expect(bad.status).toBe(0);
			expect(retireContext(bad.stdout, "PostToolUse")).toBe(
				"[odin-hook] handoff not retired: the hook event is not valid JSON",
			);
			const gone = `${TMP}/gone${count++}\nline`;
			const missing = retire(wt, typed("odin:implement", gone));
			expect(missing.status).toBe(0);
			const missingContext = retireContext(
				missing.stdout,
				"UserPromptExpansion",
			);
			expect(
				missingContext.startsWith(
					"[odin-hook] handoff not retired: cwd does not exist: ",
				),
			).toBe(true);
			expect(missingContext).not.toContain("\n");
			expect(write(wt, "--next", "/odin:deep-review main").status).toBe(0);
			const before = readFileSync(handoffPath(wt), "utf8");
			mkdirSync(supersededPath(wt));
			writeFileSync(join(supersededPath(wt), "keep.txt"), "x");
			const blocked = retire(wt, started("odin:validate", wt));
			expect(blocked.status).toBe(0);
			expect(
				retireContext(blocked.stdout, "PostToolUse").startsWith(
					"[odin-hook] handoff not retired: cannot move ",
				),
			).toBe(true);
			expect(readFileSync(handoffPath(wt), "utf8")).toBe(before);
		},
		TEST_TIMEOUT,
	);
});

describe("chain handoff retire hook, revision 1 (S31)", () => {
	it(
		"a broken worktree pointer is reported, not silent",
		() => {
			const dangling = fresh("dangling");
			mkdirSync(dangling);
			writeFileSync(
				join(dangling, ".git"),
				`gitdir: ${TMP}/missing${count++}/.git/worktrees/x\n`,
			);
			const res = retire(dangling, typed("odin:implement", dangling));
			expect(res.status).toBe(0);
			expect(
				retireContext(res.stdout, "UserPromptExpansion").startsWith(
					"[odin-hook] handoff not retired: git refused ",
				),
			).toBe(true);
			const plain = fresh("plain");
			mkdirSync(plain);
			expect(retire(plain, typed("odin:implement", plain))).toEqual({
				status: 0,
				stdout: "",
				stderr: "",
			});
		},
		TEST_TIMEOUT,
	);

	it("an unreadable hook event is reported with its own reason", async () => {
		const { readEvent } = await import("../hooks/chain-handoff-retire.mjs");
		const unreadable = () => {
			throw Object.assign(new Error("x"), { code: "EISDIR" });
		};
		expect(readEvent(unreadable)).toEqual({
			problem: "cannot read the hook event (EISDIR)",
		});
		expect(readEvent(() => "{oops")).toEqual({
			problem: "the hook event is not valid JSON",
		});
		expect(readEvent(() => '{"a":1}')).toEqual({ event: { a: 1 } });
	});
});
