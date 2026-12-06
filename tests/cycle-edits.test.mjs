// tests/cycle-edits.test.mjs: the cycle hook's edit records (W4e A). An edit through
// Edit, Write, MultiEdit or NotebookEdit appends { event: "edit", kind } to the
// worktree's shard, kind from the file's place in the repository, never its path; the
// cycles reader gives the same numbers with edit lines between the others. Seams: the
// hook process (hooks/record-cycle-event.mjs) with the event JSON on stdin, and the
// reader CLI (skills/_shared/cycles.mjs), in fixture repositories.

import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { readAllCycleLogs } from "../skills/_shared/cycles.mjs";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = join(ROOT, "hooks", "record-cycle-event.mjs");
const READER = join(ROOT, "skills", "_shared", "cycles.mjs");
const NOT_RECORDED = "[odin-hook] cycle event not recorded:";
const ISO_UTC = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const TEST_TIMEOUT = scaled(60_000);

const TMP = mkdtempSync(join(tmpdir(), "odin-w4e-")).replaceAll("\\", "/");
afterAll(() => rmSync(TMP, { recursive: true, force: true }));

let count = 0;
/** A fresh repository on `branch`. */
function repoOn(branch) {
	const dir = initRepo(`${TMP}/r${count++}`);
	git(dir, "switch", "-q", "-c", branch);
	return dir;
}

const commonDir = (dir) =>
	git(dir, "rev-parse", "--path-format=absolute", "--git-common-dir");
const logPath = (dir) => resolve(commonDir(dir), "odin", "cycles.jsonl");

/** The lines the hook wrote, every shard read together; never the legacy log. */
function logLines(dir) {
	expect(existsSync(logPath(dir)), "the hook wrote the legacy log").toBe(false);
	return readAllCycleLogs(commonDir(dir)).records.map((rec) =>
		JSON.stringify(rec),
	);
}

function runHook(event) {
	const res = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify(event),
		encoding: "utf-8",
		timeout: 10_000,
	});
	return { status: res.status, stdout: res.stdout ?? "" };
}

function expectSilent(res) {
	expect(res.status).toBe(0);
	expect(res.stdout).toBe("");
}

/** The hookSpecificOutput a broken run printed. */
function noteOf(res) {
	expect(res.status).toBe(0);
	expect(res.stdout, "the hook printed no note").not.toBe("");
	return JSON.parse(res.stdout).hookSpecificOutput;
}

const editEvent = (cwd, tool, input) => ({
	hook_event_name: "PostToolUse",
	tool_name: tool,
	session_id: "s1",
	cwd,
	tool_input: input,
	tool_response: {},
});

/** Writes `rel` in `repo` (the edit already happened when PostToolUse fires). */
const touch = (repo, rel) => {
	const file = join(repo, ...rel.split("/"));
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, "x\n");
	return file;
};

describe("W4e edit records", () => {
	it(
		"records each edit tool's file as source, test, artifact or other, never the path",
		() => {
			const repo = repoOn("feat/x");
			const cases = [
				["Edit", "file_path", "src/secretname.ts", "source"],
				["Write", "file_path", "tests/secretname.test.ts", "test"],
				["MultiEdit", "file_path", ".odin/artifacts/secretname.md", "artifact"],
				["NotebookEdit", "notebook_path", "docs/secretname.ipynb", "other"],
				["Write", "file_path", ".odin/evidence/secretname.mjs", "artifact"],
				["Edit", "file_path", "README-secretname.md", "other"],
			];
			for (const [tool, key, rel] of cases)
				expectSilent(
					runHook(editEvent(repo, tool, { [key]: touch(repo, rel) })),
				);
			// A path relative to the event's cwd is read from there.
			touch(repo, "src/sub/secretrel.py");
			expectSilent(
				runHook(
					editEvent(join(repo, "src"), "Edit", {
						file_path: "sub/secretrel.py",
					}),
				),
			);
			const lines = logLines(repo);
			for (const line of lines) {
				expect(line).not.toContain("secret");
				expect(line).not.toContain(repo);
			}
			const recs = lines.map((l) => JSON.parse(l));
			expect(recs.map((r) => r.kind)).toEqual([
				...cases.map(([, , , kind]) => kind),
				"source",
			]);
			expect(Object.keys(recs[0]).sort()).toEqual(
				["branch", "event", "kind", "session", "time", "v"].sort(),
			);
			expect(recs[0]).toMatchObject({
				v: 1,
				branch: "feat/x",
				session: "s1",
				event: "edit",
			});
			expect(recs[0].time).toMatch(ISO_UTC);
		},
		TEST_TIMEOUT,
	);

	it(
		"records nothing outside a repository or outside the worktree, and says when the path is missing",
		() => {
			const plain = `${TMP}/plain${count++}`;
			mkdirSync(plain);
			const loose = join(plain, "loose.ts");
			writeFileSync(loose, "x\n");
			expectSilent(runHook(editEvent(plain, "Write", { file_path: loose })));
			expect(readdirSync(plain)).toEqual(["loose.ts"]);

			const repo = repoOn("feat/x");
			expectSilent(runHook(editEvent(repo, "Write", { file_path: loose })));
			expect(logLines(repo)).toEqual([]);

			const missing = noteOf(runHook(editEvent(repo, "Edit", {})));
			expect(missing.hookEventName).toBe("PostToolUse");
			expect(missing.additionalContext.startsWith(NOT_RECORDED)).toBe(true);
			expect(missing.additionalContext).toContain(
				"Edit input has no file path",
			);
			expect(logLines(repo)).toEqual([]);
		},
		TEST_TIMEOUT,
	);

	it(
		"leaves the reader's counts as they were when edit lines sit between the others",
		() => {
			const repo = repoOn("feat/x");
			const path = logPath(repo);
			mkdirSync(dirname(path), { recursive: true });
			const line = (minute, fields) =>
				JSON.stringify({
					v: 1,
					time: `2026-10-06T10:0${minute}:00.000Z`,
					branch: "feat/x",
					session: "s1",
					...fields,
				});
			const base = [
				line(1, { event: "stage", stage: "implement", via: "command" }),
				line(3, { event: "decision", questions: 2 }),
				line(5, { event: "dispatch", agent: "x", agent_id: "a1" }),
				line(7, { event: "agent-done", agent: "x", agent_id: "a1" }),
				line(9, { event: "stage", stage: "validate", via: "skill" }),
			];
			const read = () =>
				spawnSync(process.execPath, [READER], {
					cwd: repo,
					encoding: "utf-8",
					timeout: 20_000,
				});
			writeFileSync(path, `${base.join("\n")}\n`);
			const before = read();
			const edits = [
				line(2, { event: "edit", kind: "test" }),
				line(4, { event: "edit", kind: "source" }),
				line(6, { event: "edit", kind: "artifact" }),
				line(8, { event: "edit", kind: "other" }),
			];
			const mixed = base.flatMap((l, i) =>
				i < edits.length ? [l, edits[i]] : [l],
			);
			writeFileSync(path, `${mixed.join("\n")}\n`);
			const after = read();
			expect(after.stderr).toBe("");
			expect(after.status).toBe(0);
			expect(after.stdout).toBe(before.stdout);
			expect(after.stdout).not.toContain("unreadable");
		},
		TEST_TIMEOUT,
	);
});
