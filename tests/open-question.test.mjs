// tests/open-question.test.mjs: when a question to the developer is still open
// (status-waiting.ts waitingOn), read the same by `odin next`, `odin status --all` and
// `odin board`. Only the asker can show that its question ended, by what it does itself
// after it: an edit, a stage, the end of its turn or, for the main session, a `/clear`.
// Another session in the worktree, the agents of the session that asked, or the main
// session when a fork of it asked, never close it, and neither does age.
// Seams: the cycle hook and hooks/end-asks.mjs on stdin, the cycle shard, the ask marker
// and the CLI.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	utimesSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardPath } from "../skills/_shared/cycles.mjs";
import { next, odin } from "./helpers/next-fixtures.mjs";
import {
	commonDirOf,
	git,
	ignoredOdinRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-question-");
afterEach(clean);

const hookFile = (name) =>
	fileURLToPath(new URL(`../hooks/${name}`, import.meta.url));
const HOOK = hookFile("record-cycle-event.mjs");
const END_HOOK = hookFile("end-asks.mjs");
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

/** Runs the hook `file` with `input` on stdin: it exits 0 and prints nothing; returns
    its stderr. */
const runHook = (file, input) => {
	const res = spawnSync(process.execPath, [file], {
		input,
		encoding: "utf-8",
		timeout: scaled(10_000),
	});
	expect(res.status).toBe(0);
	expect(res.stdout).toBe("");
	return res.stderr;
};

/** The cycle hook on an edit in `dir` by `session`, now. */
const hookEdit = (dir, session, fields = {}) =>
	runHook(
		HOOK,
		JSON.stringify({
			hook_event_name: "PostToolUse",
			tool_name: "Write",
			session_id: session,
			cwd: dir,
			tool_input: { file_path: `${dir}/src/a.ts` },
			tool_response: {},
			...fields,
		}),
	);

/** The cycle hook on a question asked in `dir`, now: by another session, unless
    `fields` say who. */
const hookAsk = (dir, fields = {}) =>
	runHook(
		HOOK,
		JSON.stringify({
			hook_event_name: "PreToolUse",
			tool_name: "AskUserQuestion",
			tool_use_id: "now",
			session_id: "other",
			cwd: dir,
			tool_input: { questions: [] },
			...fields,
		}),
	);

/** hooks/end-asks.mjs on the event `name` of the session `asker` in `dir`. */
const endHook = (dir, name, fields = {}) =>
	runHook(
		END_HOOK,
		JSON.stringify({
			hook_event_name: name,
			session_id: "asker",
			cwd: dir,
			...fields,
		}),
	);

/** The names of the stored markers, without `.json`. */
const markers = (dir) =>
	readdirSync(join(commonDirOf(dir), "odin", "asks"))
		.map((name) => name.replace(/\.json$/, ""))
		.sort();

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

describe("the asking session ends its turn or is cleared (hooks/end-asks.mjs)", () => {
	it(
		"the end of its turn ends its question, from any worktree, and no other session's",
		() => {
			const dir = ignoredOdinRepo(temp());
			const linked = `${dir}-linked`;
			git(dir, "worktree", "add", "-q", "-b", "feat/l", linked);
			ask(dir, "a", 5);
			ask(dir, "b", 5, { session_id: "other" });
			ask(dir, "c", 5, { session_id: null });
			expect(endHook(linked, "Stop")).toBe("");
			expect(markers(dir)).toEqual(["b", "c"]);
		},
		TIMEOUT,
	);

	it(
		"a /clear ends its question",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5);
			expect(endHook(dir, "SessionEnd", { reason: "clear" })).toBe("");
			expect(readers(dir)).toEqual(ENDED);
		},
		TIMEOUT,
	);

	it(
		"any other end of the session, a prompt it may have been sent, and an agent's stop leave it open",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5);
			for (const reason of ["resume", "logout", "prompt_input_exit", "other"])
				endHook(dir, "SessionEnd", { reason });
			endHook(dir, "SessionEnd");
			endHook(dir, "UserPromptSubmit", { prompt: "go on" });
			endHook(dir, "SubagentStop", { agent_id: "1" });
			endHook(dir, "Stop", { agent_id: "1" });
			expect(readers(dir)).toEqual(OPEN);
		},
		TIMEOUT,
	);

	it(
		"says on stderr only what it could not read, and leaves the question open",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5);
			const marker = put(commonDirOf(dir), "odin/asks/bad.json", "{");
			expect(runHook(END_HOOK, "{")).toMatch(/not valid JSON/);
			expect(endHook(dir, "Stop", { session_id: null })).toMatch(
				/no session_id/,
			);
			expect(markers(dir)).toEqual(["a", "bad"]);
			expect(endHook(dir, "Stop")).toMatch(/bad\.json unreadable/);
			expect(existsSync(marker)).toBe(true);
			expect(markers(dir)).toEqual(["bad"]);
		},
		TIMEOUT,
	);

	it(
		"has nothing to do, and says nothing, outside a repository or with no question",
		() => {
			expect(endHook(temp(), "Stop")).toBe("");
			expect(endHook(ignoredOdinRepo(temp()), "Stop")).toBe("");
		},
		TIMEOUT,
	);

	it("is registered on the end of a turn, of a subagent too, and on no end of a session but a clear", () => {
		const { hooks } = JSON.parse(readFileSync(hookFile("hooks.json"), "utf-8"));
		const registered = Object.entries(hooks).flatMap(([event, entries]) =>
			entries
				.filter((entry) =>
					entry.hooks.some((h) => h.command.includes("/hooks/end-asks.mjs")),
				)
				.map(({ matcher }) => [event, matcher]),
		);
		expect(registered).toEqual([
			["SubagentStop", ""],
			["Stop", ""],
			["SessionEnd", "clear"],
		]);
	});
});

describe("a question a fork of the session asked", () => {
	const FORK = { session_id: "asker", agent_id: "f1" };
	/** A question of the fork in a repository whose next step is an agent's (exit 0). */
	const forkAsked = () => {
		const dir = ignoredOdinRepo(temp());
		put(
			dir,
			".odin/artifacts/discover/d.md",
			"---\nbranch: main\nstatus: complete\n---\n# Brief\n",
		);
		hookAsk(dir, FORK);
		return dir;
	};

	it.each([
		["the main session ends its turn", (dir) => endHook(dir, "Stop")],
		["the main session edits a file", (dir) => hookEdit(dir, "asker")],
		[
			"the main session is cleared",
			(dir) => endHook(dir, "SessionEnd", { reason: "clear" }),
		],
		[
			"another agent of the session edits a file",
			(dir) => hookEdit(dir, "asker", { agent_id: "f2" }),
		],
		[
			"another agent of the session stops",
			(dir) => endHook(dir, "SubagentStop", { agent_id: "f2" }),
		],
		[
			"an agent of another session with the same id stops",
			(dir) =>
				endHook(dir, "SubagentStop", { session_id: "other", agent_id: "f1" }),
		],
	])(
		"stays open when %s",
		(_, act) => {
			const dir = forkAsked();
			act(dir);
			expect(next(dir).exitCode).toBe(1);
			expect(readers(dir)).toEqual(OPEN);
		},
		TIMEOUT,
	);

	it(
		"stays open when the main session starts a stage",
		() => {
			const dir = forkAsked();
			record(dir, "asker", -1, {
				event: "stage",
				stage: "design",
				via: "skill",
			});
			expect(readers(dir)).toEqual(OPEN);
		},
		TIMEOUT,
	);

	it.each([
		["edits a file", (dir) => hookEdit(dir, "asker", { agent_id: "f1" })],
		[
			"stops",
			(dir) =>
				expect(endHook(dir, "SubagentStop", { agent_id: "f1" })).toBe(""),
		],
	])(
		"ends once that fork %s",
		(_, act) => {
			const dir = forkAsked();
			act(dir);
			expect(next(dir).exitCode).toBe(0);
			expect(readers(dir)).toEqual(ENDED);
		},
		TIMEOUT,
	);

	it(
		"does not end with the main session's own question",
		() => {
			const dir = forkAsked();
			ask(dir, "a", 5);
			endHook(dir, "Stop");
			expect(markers(dir)).toEqual(["now"]);
		},
		TIMEOUT,
	);

	it(
		"odin next says that a subagent asked, and which",
		() => {
			const { envelope } = next(forkAsked());
			expect(envelope.next).toContain(
				"the open question of subagent f1 of session asker in ",
			);
			expect(envelope.data.reason).toMatch(
				/^subagent f1 of session asker asked a question .* if that subagent is gone, delete its marker /,
			);
			expect(envelope.data.gate.evidence).toEqual([
				expect.stringMatching(/: subagent f1 of session asker, asked /),
			]);
		},
		TIMEOUT,
	);

	it(
		"a marker whose agent_id is no text is broken, never the session's own",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5, { agent_id: 7 });
			const { exitCode, envelope } = next(dir);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/a\.json unreadable: .*agent_id/);
		},
		TIMEOUT,
	);

	it(
		"a subagent's stop that names no agent ends nothing, in silence; one that names it wrong is told",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "a", 5);
			expect(endHook(dir, "SubagentStop")).toBe("");
			expect(endHook(dir, "SubagentStop", { agent_id: "" })).toBe("");
			expect(endHook(dir, "SubagentStop", { agent_id: 7 })).toMatch(
				/agent_id is no text/,
			);
			expect(markers(dir)).toEqual(["a"]);
		},
		TIMEOUT,
	);
});

describe("a new question never deletes an old one that is open", () => {
	it(
		"a question left for days stays; ended ones and those of a removed worktree go",
		() => {
			const dir = ignoredOdinRepo(temp());
			const gone = `${dir}-gone`;
			git(dir, "worktree", "add", "-q", "-b", "feat/g", gone);
			const old = ask(dir, "old", 4 * 24 * 60);
			const days = new Date(ago(4 * 24 * 60));
			utimesSync(old, days, days);
			ask(dir, "ended", 5, { session_id: "busy" });
			record(dir, "busy", 1, EDIT);
			ask(dir, "gone", 5, { worktree: gone });
			rmSync(gone, { recursive: true, force: true });
			hookAsk(dir);
			expect(markers(dir)).toEqual(["now", "old"]);
			expect(next(dir).envelope.data.gate.evidence).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"a worktree on a drive or system this one cannot see counts as there",
		() => {
			const dir = ignoredOdinRepo(temp());
			ask(dir, "far", 5, { worktree: `${dir}-no/such/place` });
			ask(dir, "nowhere", 5, { worktree: null });
			hookAsk(dir);
			expect(markers(dir)).toEqual(["far", "now", "nowhere"]);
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
