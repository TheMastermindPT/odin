// tests/open-question.test.mjs: when a question to the developer is still open
// (status-waiting.ts waitingOn), read the same by `odin next`, `odin status --all` and
// `odin board`. Only the session that asked can show that its question ended, by what it
// does itself after it: an edit or a stage. Another session in the worktree, or the
// asking session's own agents (which run on while the question waits), never close it.
// Seams: the cycle hook on stdin, the cycle shard, the ask marker and the CLI.

import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardPath } from "../skills/_shared/cycles.mjs";
import { next, odin } from "./helpers/next-fixtures.mjs";
import { commonDirOf, ignoredOdinRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-question-");
afterEach(clean);

const HOOK = fileURLToPath(
	new URL("../hooks/record-cycle-event.mjs", import.meta.url),
);
const MINUTE = 60_000;
const ago = (minutes) => Date.now() - minutes * MINUTE;

/** A question `name` asked in `dir`, `minutes` ago, as the cycle hook stores it. */
const ask = (dir, name, minutes, fields = {}) =>
	put(
		commonDirOf(dir),
		`odin/asks/${name}.json`,
		JSON.stringify({
			at: ago(minutes),
			session_id: "asker",
			worktree: dir,
			branch: "main",
			...fields,
		}),
	);

/** A cycle record of `session` in the shard of `dir`, `minutes` ago. */
const record = (dir, session, minutes, fields) => {
	const file = cycleShardPath(commonDirOf(dir), dir);
	mkdirSync(dirname(file), { recursive: true });
	const time = new Date(ago(minutes)).toISOString();
	appendFileSync(
		file,
		`${JSON.stringify({ v: 1, time, branch: "main", session, ...fields })}\n`,
	);
};

const EDIT = { event: "edit", kind: "source" };

/** The cycle hook on an edit in `dir` by `session`, now. */
const hookEdit = (dir, session, fields = {}) => {
	const res = spawnSync(process.execPath, [HOOK], {
		input: JSON.stringify({
			hook_event_name: "PostToolUse",
			tool_name: "Write",
			session_id: session,
			cwd: dir,
			tool_input: { file_path: `${dir}/src/a.ts` },
			tool_response: {},
			...fields,
		}),
		encoding: "utf-8",
		timeout: scaled(10_000),
	});
	expect(res.stdout).toBe("");
};

/** Whether each of the three commands says a question is open in `dir`. */
const readers = (dir) => {
	const rowOf = (worktrees) => worktrees[0].waiting_on.who === "human";
	return {
		next: next(dir).envelope.data.state === "question-open",
		all: rowOf(odin(dir, ["status", "--all"]).envelope.data.worktrees),
		board: rowOf(
			odin(dir, ["board", "--stdout"]).envelope.data.board.worktrees,
		),
	};
};
const OPEN = { next: true, all: true, board: true };
const ENDED = { next: false, all: false, board: false };

describe("a question stays open", () => {
	it(
		"while another session goes on working in the same worktree",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5);
			record(dir, "other", 2, EDIT);
			record(dir, "other", 1, {
				event: "stage",
				stage: "design",
				via: "skill",
			});
			expect(readers(dir)).toEqual(OPEN);
		},
		TIMEOUT,
	);

	it(
		"while agents of the asking session start, edit and finish",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5);
			record(dir, "asker", 4, { event: "brief", agent: "x", brief_bytes: 1 });
			record(dir, "asker", 3, { event: "dispatch", agent: "x", agent_id: "1" });
			record(dir, "asker", 2, {
				event: "agent-done",
				agent: "x",
				agent_id: "1",
			});
			hookEdit(dir, "asker", { agent_id: "1", agent_type: "x" });
			expect(readers(dir)).toEqual(OPEN);
		},
		TIMEOUT,
	);

	it(
		"when the asking session got an answer to another question asked beside it",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5);
			record(dir, "asker", 1, { event: "decision", questions: 1 });
			expect(readers(dir)).toEqual(OPEN);
		},
		TIMEOUT,
	);

	it(
		"when a newer question of another session has ended",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5);
			ask(dir, "b", 3, { session_id: "other" });
			record(dir, "other", 1, EDIT);
			expect(readers(dir)).toEqual(OPEN);
			expect(next(dir).envelope.next).toContain("session asker");
		},
		TIMEOUT,
	);
});

describe("a question has ended", () => {
	it(
		"once the asking session itself edits a file",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5);
			hookEdit(dir, "asker");
			expect(readers(dir)).toEqual(ENDED);
		},
		TIMEOUT,
	);

	it(
		"once the asking session itself starts a stage",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5);
			record(dir, "asker", 1, {
				event: "stage",
				stage: "design",
				via: "skill",
			});
			expect(readers(dir)).toEqual(ENDED);
		},
		TIMEOUT,
	);
});

describe("odin next says which question is open", () => {
	it(
		"names the session, the age and the marker to delete when that session is gone",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 180);
			const { exitCode, envelope } = next(dir);
			expect(exitCode).toBe(1);
			expect(envelope.next).toMatch(
				/^none \(answer the open question of session asker in .+\)$/,
			);
			expect(envelope.data.reason).toMatch(
				/^session asker asked a question 3h ago and nothing shows it ended; if that session is gone, delete its marker .*odin\/asks\/a\.json$/,
			);
		},
		TIMEOUT,
	);

	it(
		"lists every open one, the newest first",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 180);
			ask(dir, "b", 5, { session_id: "other" });
			const { gate, reason } = next(dir).envelope.data;
			expect(reason).toMatch(/^session other asked a question 5m ago/);
			expect(gate).toMatchObject({ name: "question", state: "awaiting" });
			expect(gate.evidence).toEqual([
				expect.stringMatching(/b\.json: session other, asked 5m ago$/),
				expect.stringMatching(/a\.json: session asker, asked 3h ago$/),
			]);
		},
		TIMEOUT,
	);

	it(
		"a marker that names no session is open, and says so",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5, { session_id: null });
			record(dir, null, 1, EDIT);
			expect(readers(dir)).toEqual(OPEN);
			expect(next(dir).envelope.data.reason).toMatch(
				/^a session its marker does not name asked a question 5m ago/,
			);
		},
		TIMEOUT,
	);

	it(
		"a session that is no text is broken, never ended",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5, { session_id: 7 });
			const { exitCode, envelope } = next(dir);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/a\.json unreadable: .*session_id/);
		},
		TIMEOUT,
	);
});
