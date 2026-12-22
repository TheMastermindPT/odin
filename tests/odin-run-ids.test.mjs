// tests/odin-run-ids.test.mjs: a question of `odin run` has an id, and the answer names it
// (src/run-fleet.ts, src/run-list.ts). The rules behind every case: an answer reaches the
// session that asked, or nothing is sent at all; and a log that cannot be read is never
// reported as "no open question". The real `claude` is never called (fake-claude.mjs).

import { spawn } from "node:child_process";
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { validate } from "../src/json-schema-check.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { fakeClaude, result, text } from "./helpers/fake-claude.mjs";
import { world } from "./helpers/next-fixtures.mjs";
import { commonDirOf, git, gitDirOf, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-ids-");
afterEach(clean);

const BIN = fileURLToPath(new URL("../bin/odin", import.meta.url));
const MIN = 60_000;
const ASKED = JSON.stringify({
	questions: [
		{
			question: "Which games?",
			header: "Games",
			multiSelect: false,
			options: [{ label: "Recent" }, { label: "Old" }],
		},
	],
});

/** Feature alpha with slice s1 to build in the worktree `linked`, and a second worktree
    `second` where no run ever was. */
const twoWorktrees = () => {
	const root = temp();
	const { dir: main } = world(root, { build: false });
	git(main, "switch", "-q", "main");
	const [dir, second] = [`${root}/linked`, `${root}/second`];
	git(main, "worktree", "add", "-q", dir, "feat/s1");
	git(main, "worktree", "add", "-q", "-b", "feat/other", second, "main");
	return { root, main, dir, second, claude: fakeClaude(`${root}/bin`) };
};

/** `odin run ...args` in `dir`; `during` is one function per wait. */
const run = (
	w,
	args = [],
	{ dir = w.dir, during = [], now = Date.now } = {},
) => {
	const said = [];
	const left = [...during];
	let skipped = 0;
	const end = Date.now() + scaled(60_000);
	const outcome = runFeature(args, {
		cwd: dir,
		env: w.claude.env,
		say: (line) => said.push(line),
		now: () => now() + skipped,
		sleep: () => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			left.shift()?.((ms) => {
				skipped += ms;
			});
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	return { exitCode, envelope, said, text: outcome.text ?? "" };
};

/** The nth call of the fake, ended with `words`. */
const turn = (w, n, words) => [
	() => w.claude.called(n),
	() => w.claude.end(words),
];

/** The run in `linked` stopped with a question: its stop, and the question's id. */
const askedIn = (w) => {
	const stop = run(w, [], { during: turn(w, 1, `ODIN-QUESTION ${ASKED}`) });
	const id = `${w.claude.calls()[0].id.slice(0, 8)}.1`;
	return { stop, id };
};

const logFile = (w, dir) =>
	join(commonDirOf(w.main), "odin", "run", cycleShardId(dir), "steps.jsonl");

/** Writes the log of `dir` as another run left it: these lines, or texts as given. */
const logLines = (w, dir, ...lines) => {
	const file = logFile(w, dir);
	mkdirSync(join(file, ".."), { recursive: true });
	for (const line of lines)
		appendFileSync(
			file,
			`${typeof line === "string" ? line : JSON.stringify({ schema: 2, ...line })}\n`,
		);
	return file;
};

const OTHER = "aaaaaaaa-0000-4000-8000-000000000000";
const starting = (fields = {}) => ({
	event: "starting",
	at: "2026-12-19T10:00:00.000Z",
	id: OTHER,
	turn: 1,
	since: Date.parse("2026-12-19T10:00:00.000Z"),
	label: "beta s2",
	stage: "implement",
	next: "/odin:implement x",
	key: "k",
	...fields,
});
const asks = (fields = {}) => ({
	event: "asked",
	at: "2026-12-19T10:05:00.000Z",
	id: OTHER,
	asked: "Which colour?",
	...fields,
});
const NOON = () => Date.parse("2026-12-19T12:05:00.000Z");

/** Says that a run works in `dir` now. */
const followed = (w, dir) => {
	const lock = join(logFile(w, dir), "..", "lock");
	mkdirSync(lock, { recursive: true });
	writeFileSync(
		join(lock, "owner.json"),
		JSON.stringify({ pid: process.pid, host: hostname() }),
	);
};

/** Nothing was sent: exit 2 for this reason, and no call beyond the first `calls`. */
const refuses = (w, outcome, why, calls = 1) => {
	expect(outcome.exitCode).toBe(2);
	expect(outcome.envelope.summary).toMatch(why);
	expect(w.claude.calls()).toHaveLength(calls);
};

const answerOf = (dir) => {
	const file = `${gitDirOf(dir)}/odin/last-answer.json`;
	return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : null;
};

describe("--answer-to", () => {
	it.each(["main", "second", "dir"])(
		"called from %s, the answer reaches the session that asked, and is kept in its worktree only",
		(from) => {
			const w = twoWorktrees();
			const { stop, id } = askedIn(w);
			expect(stop.text).toContain(`(id ${id})`);
			expect(stop.text).toContain(
				`Answer with odin run --answer-to=${id} --answer="<text>"`,
			);
			expect(stop.envelope.data.id).toBe(id);
			const { said } = run(w, [`--answer-to=${id}`, "--answer=Old"], {
				dir: w[from],
				during: turn(w, 2),
			});
			const [one, two] = w.claude.calls();
			expect(two).toMatchObject({
				turn: "--resume",
				id: one.id,
				cwd: one.cwd,
			});
			expect(said.includes(`${id} is in ${w.dir}`)).toBe(from !== "dir");
			expect(answerOf(w.dir)).toMatchObject({
				worktree: expect.stringMatching(/linked$/),
				questions: [{ answer: "Old" }],
			});
			expect(answerOf(w.main)).toBe(null);
			expect(answerOf(w.second)).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"an answered question is refused with the time, also after the session ended",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			run(w, [`--answer-to=${id}`, "--answer=Old"], { during: turn(w, 2) });
			const kept = answerOf(w.dir);
			for (const dir of [w.dir, w.main])
				refuses(
					w,
					run(w, [`--answer-to=${id}`, "--answer=Recent"], { dir }),
					/^\w{8}\.1 was answered at (\d{4}-\d\d-\d\d )?\d\d:\d\d; nothing was sent$/,
					2,
				);
			expect(answerOf(w.dir)).toEqual(kept);
		},
		TIMEOUT,
	);

	it(
		"an unknown id, a future turn and a bad id are refused",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			for (const to of ["00000000.1", id.replace(/1$/, "2")])
				refuses(
					w,
					run(w, [`--answer-to=${to}`, "--answer=x"]),
					/^no question has the id \S+; nothing was sent/,
				);
			refuses(w, run(w, ["--answer-to=1", "--answer=x"]), /takes the id/);
			refuses(w, run(w, [`--answer-to=${id}`]), /goes with --answer/);
		},
		TIMEOUT,
	);

	it(
		"an unknown id beside a damaged log cannot be told, and names the line",
		() => {
			const w = twoWorktrees();
			logLines(w, w.second, starting(), '{"event":"as');
			refuses(
				w,
				run(w, ["--answer-to=00000000.1", "--answer=x"]),
				/^cannot tell which question 00000000\.1 is: line 2 of .*steps\.jsonl is damaged; nothing was sent$/,
				0,
			);
		},
		TIMEOUT,
	);

	it(
		"a damaged log elsewhere does not stop an answer that names its question",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			logLines(w, w.second, "{");
			run(w, [`--answer-to=${id}`, "--answer=Old"], { during: turn(w, 2) });
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"two sessions with one short id: refused, and the whole id tells them apart",
		() => {
			const w = twoWorktrees();
			const twin = "aaaaaaaa-1111-4000-8000-000000000000";
			logLines(w, w.second, starting(), asks());
			logLines(w, w.dir, starting({ id: twin }), asks({ id: twin }));
			refuses(
				w,
				run(w, ["--answer-to=aaaaaaaa.1", "--answer=x"]),
				/names 2 sessions; nothing was sent/,
				0,
			);
			// One step: the handmade log is of no step that odin next knows.
			run(w, [`--answer-to=${twin}.1`, "--answer=x", "--max-steps=1"], {
				during: turn(w, 1),
			});
			expect(w.claude.calls().map((call) => call.id)).toEqual([twin]);
		},
		TIMEOUT,
	);

	it(
		"a session at work, one a newer session replaced, and one the run went past get nothing",
		() => {
			const w = twoWorktrees();
			const send = (to) => run(w, [`--answer-to=${to}`, "--answer=x"]);
			logLines(w, w.second, starting());
			refuses(
				w,
				send("aaaaaaaa.1"),
				/cannot tell whether beta s2 implement has asked something.*run odin run in .*second; nothing was sent/,
				0,
			);
			const ended = { event: "ended", id: OTHER, outcome: "finished" };
			logLines(w, w.second, ended, { event: "command", next: "n" });
			refuses(w, send("aaaaaaaa.1"), /asked nothing, and the run went on/, 0);
			const id = "bbbbbbbb-0000-4000-8000-000000000000";
			logLines(w, w.second, starting({ id }), asks({ id }));
			refuses(w, send("aaaaaaaa.1"), /is over: a newer session started/, 0);
		},
		TIMEOUT,
	);

	it(
		"two callers with the same question at once: one is sent, the other is refused",
		async () => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			const call = (answer) =>
				new Promise((resolve) => {
					const child = spawn(
						process.execPath,
						[BIN, "run", `--answer-to=${id}`, `--answer=${answer}`],
						{ cwd: w.main, env: w.claude.env },
					);
					let out = "";
					child.stdout.on("data", (part) => {
						out += part;
					});
					child.stderr.resume();
					child.once("close", (code) => resolve({ code, out, answer }));
				});
			const callers = [call("Recent"), call("Old")];
			const lost = await Promise.race(callers);
			expect(lost.code).toBe(2);
			expect(lost.out).toMatch(/another odin run is in progress|was answered/);
			w.claude.called(2);
			w.claude.end();
			const codes = (await Promise.all(callers)).map(({ code }) => code);
			expect(codes.toSorted()).toEqual([1, 2]);
			const [, sent, ...more] = w.claude.calls();
			expect(more).toEqual([]);
			expect(sent.prompt).not.toContain(`\n\n${lost.answer}\n\n`);
			expect(answerOf(w.dir).questions[0].answer).not.toBe(lost.answer);
		},
		TIMEOUT,
	);
});

describe("a plain --answer", () => {
	it(
		"never reaches a session that has no open question",
		() => {
			const w = twoWorktrees();
			askedIn(w);
			run(w, ["--answer=Old"], { during: turn(w, 2) });
			refuses(
				w,
				run(w, ["--answer=Old"]),
				/^the last session here \(alpha s1 implement\) has no open question, so nothing was sent/,
				2,
			);
		},
		TIMEOUT,
	);

	it.each([
		[
			"an open question",
			[starting(), asks()],
			/beta s2 implement.*aaaaaaaa\.1/,
		],
		["a damaged log", ["{"], /line 1 of .* is damaged/],
	])(
		"is refused while a second worktree has %s, and the id still works",
		(_, lines, why) => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			logLines(w, w.second, ...lines);
			const refused = run(w, ["--answer=Old"]);
			refuses(w, refused, new RegExp(`--answer-to=${id}`));
			expect(refused.envelope.diagnostics.join("\n")).toMatch(why);
			expect(answerOf(w.dir)).toBe(null);
			run(w, [`--answer-to=${id}`, "--answer=Old"], { during: turn(w, 2) });
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"where no run was, names the question that is open elsewhere",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			const refused = run(w, ["--answer=Old"], { dir: w.main });
			refuses(w, refused, /^there is no session to answer here/);
			expect(refused.envelope.diagnostics.join("\n")).toContain(`id ${id}`);
		},
		TIMEOUT,
	);
});

describe("the stops that ask for words without a question", () => {
	it(
		"nothing changed: its id reaches the session once",
		() => {
			const w = twoWorktrees();
			const { text } = run(w, [], { during: turn(w, 1, "Shall I?") });
			const to = /--answer-to=(\w{8}\.1) --answer="<text>"/.exec(text)?.[1];
			const call = [`--answer-to=${to}`, "--answer=yes"];
			run(w, call, { dir: w.main, during: turn(w, 2) });
			expect(w.claude.calls()[1].turn).toBe("--resume");
			refuses(w, run(w, call), /was answered at/, 2);
		},
		TIMEOUT,
	);

	it(
		"a turn that was lost after the model spoke: the same",
		() => {
			const w = twoWorktrees();
			const { envelope } = run(w, [], {
				during: [
					() => w.claude.called(1),
					() => w.claude.print(text("I read the spec.")),
					() => w.claude.stop({ lines: [result("Limit", { is_error: true })] }),
				],
			});
			const to = /--answer-to=(\w{8}\.1) --answer="go on"/.exec(
				envelope.summary,
			)?.[1];
			run(w, [`--answer-to=${to}`, "--answer=go on"], { during: turn(w, 2) });
			const [one, two] = w.claude.calls();
			expect(two).toMatchObject({ turn: "--resume", id: one.id });
		},
		TIMEOUT,
	);

	it(
		"a first turn that never started: only a new run, since there is no session to go on with",
		() => {
			const w = twoWorktrees();
			logLines(w, w.dir, starting({ since: Date.now() }));
			const outcome = run(w, [], { during: [(skip) => skip(MIN)] });
			refuses(
				w,
				outcome,
				/it did not start; run odin run again to start the step anew$/,
				0,
			);
			refuses(
				w,
				run(w, ["--answer-to=aaaaaaaa.1", "--answer=go on"]),
				/never reached Claude.*nothing was sent/,
				0,
			);
		},
		TIMEOUT,
	);
});

describe("an answer that did not reach the session", () => {
	const INIT = { type: "system", subtype: "init" };
	/** The ways a turn fails before the model said or did anything. */
	const LOST = [
		["there is no claude on PATH", null],
		["claude ends at once", { lines: [], status: 1, stderr: "no network" }],
		["claude prints no event", { lines: ["not JSON"], status: 0 }],
		["claude only starts", { lines: [INIT] }],
		[
			"claude cannot log in",
			{ lines: [INIT, result("Not logged in", { is_error: true })] },
		],
		[
			"claude prints an error of its own as a message",
			{
				lines: [
					INIT,
					{
						type: "assistant",
						message: {
							model: "<synthetic>",
							content: [{ type: "text", text: "API Error: 529" }],
						},
						error: "server_error",
					},
					result("API Error: 529", { is_error: true }),
				],
			},
		],
	];

	it.each(LOST)(
		"%s: the question stays open under its id, and the next answer is the one that counts",
		(_, told) => {
			const w = twoWorktrees();
			const { id, stop } = askedIn(w);
			const { PATH } = w.claude.env;
			if (told === null) w.claude.env.PATH = dirname(process.execPath);
			const calls = told === null ? 1 : 2;
			const lost = run(w, [`--answer-to=${id}`, "--answer=Old"], {
				during:
					told === null
						? []
						: [() => w.claude.called(2), () => w.claude.stop(told)],
			});
			refuses(
				w,
				lost,
				new RegExp(
					`question is still open: give the answer again with odin run --answer-to=${id} `,
				),
				calls,
			);
			expect(lost.envelope.summary).not.toContain("go on");
			w.claude.env.PATH = PATH;
			expect(answerOf(w.dir)).toBe(null);
			expect(run(w, ["--questions"]).text).toContain(`id ${id}`);
			expect(run(w).text).toBe(stop.text);
			run(w, [`--answer-to=${id}`, "--answer=Recent"], {
				during: turn(w, calls + 1),
			});
			const sent = w.claude.calls().at(-1);
			expect(sent).toMatchObject({ turn: "--resume" });
			expect(sent.prompt).toContain("\n\nRecent\n\n");
			expect(answerOf(w.dir).questions[0].answer).toBe("Recent");
			refuses(
				w,
				run(w, [`--answer-to=${id}`, "--answer=Old"]),
				/was answered at/,
				calls + 1,
			);
		},
		TIMEOUT,
	);

	it(
		"the runner died while it was sent: nothing is told as answered, and the next run finds out",
		() => {
			const w = twoWorktrees();
			logLines(w, w.dir, starting(), asks());
			logLines(w, w.dir, starting({ turn: 2, since: Date.now() }));
			refuses(
				w,
				run(w, ["--answer-to=aaaaaaaa.1", "--answer=x"]),
				/cannot tell whether the answer given to aaaaaaaa\.1 at .* arrived.*run odin run in .*linked; nothing was sent/,
				0,
			);
			refuses(
				w,
				run(w, [], { during: [(skip) => skip(MIN)] }),
				/it did not start; .*still open: give the answer again with odin run --answer-to=aaaaaaaa\.1 /,
				0,
			);
			expect(run(w).envelope.data.id).toBe("aaaaaaaa.1");
		},
		TIMEOUT,
	);

	it(
		"the answer is kept as soon as it arrived, also when another run follows the session",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			const stopped = new Error("the runner died");
			expect(() =>
				run(w, [`--answer-to=${id}`, "--answer=Old"], {
					during: [
						() => w.claude.called(2),
						() => {
							throw stopped;
						},
					],
				}),
			).toThrow(stopped);
			expect(answerOf(w.dir)).toBe(null);
			let kept = null;
			run(w, [], {
				during: [
					() => w.claude.print(text("I go on.")),
					() => {},
					() => {
						kept = answerOf(w.dir);
					},
					() => w.claude.end(),
				],
			});
			expect(kept.questions).toMatchObject([{ answer: "Old" }]);
		},
		TIMEOUT,
	);

	it(
		"a turn that fails after the model spoke got its answer, which stands",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			const failed = run(w, [`--answer-to=${id}`, "--answer=Old"], {
				during: [
					() => w.claude.called(2),
					() => w.claude.stop({ lines: [INIT, text("I go on.")] }),
				],
			});
			expect(failed.envelope.summary).toContain('--answer="go on"');
			expect(answerOf(w.dir).questions[0].answer).toBe("Old");
		},
		TIMEOUT,
	);

	it(
		"a later answer of the window itself is not withdrawn with it",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			const later = { at: new Date().toISOString(), session_id: "window" };
			run(w, [`--answer-to=${id}`, "--answer=Old"], {
				during: [
					() => w.claude.called(2),
					() => w.claude.print(INIT),
					() => {},
					() => {
						expect(answerOf(w.dir).questions[0].answer).toBe("Old");
						writeFileSync(
							`${gitDirOf(w.dir)}/odin/last-answer.json`,
							JSON.stringify({ ...later, worktree: w.dir, questions: [] }),
						);
						w.claude.stop({ lines: [] });
					},
				],
			});
			expect(answerOf(w.dir)).toMatchObject(later);
		},
		TIMEOUT,
	);

	it(
		"a later answer of the window itself is never overwritten",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			let later;
			run(w, [`--answer-to=${id}`, "--answer=Old"], {
				during: [
					() => w.claude.called(2),
					() => {
						const dir = `${gitDirOf(w.dir)}/odin`;
						mkdirSync(dir, { recursive: true });
						later = {
							at: new Date().toISOString(),
							session_id: "window",
							worktree: w.dir,
							questions: [],
						};
						writeFileSync(`${dir}/last-answer.json`, JSON.stringify(later));
						w.claude.end();
					},
				],
			});
			expect(answerOf(w.dir)).toEqual(later);
		},
		TIMEOUT,
	);
});

describe("which worktree a question is of", () => {
	const isOutOfReach = (w, id) => {
		const list = run(w, ["--questions"], { dir: w.main });
		expect(list.exitCode).toBe(0);
		expect(list.text).toMatch(/^no open question in a worktree that is there/);
		expect(list.text).toContain(`(id ${id}) is out of reach`);
		const sent = run(w, [`--answer-to=${id}`, "--answer=x"], { dir: w.main });
		refuses(w, sent, /cannot be answered: its worktree .*nothing was sent/);
	};

	it(
		"a worktree made again at the same path does not take over the question",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			git(w.main, "worktree", "remove", "--force", w.dir);
			git(w.main, "worktree", "add", "-q", w.dir, "feat/s1");
			isOutOfReach(w, id);
			const { envelope } = run(w, [], { during: turn(w, 2) });
			expect(w.claude.calls()[1].turn).toBe("--session-id");
			expect(envelope.data.stopped).toBe("nothing-changed");
		},
		TIMEOUT,
	);

	it(
		"a locked worktree that is not there now blocks nothing, and its question is back with it",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			git(w.main, "worktree", "lock", w.dir);
			const away = `${w.root}/away`;
			renameSync(w.dir, away);
			isOutOfReach(w, id);
			logLines(w, w.second, starting(), asks());
			run(w, ["--answer=x", "--max-steps=1"], {
				dir: w.second,
				during: turn(w, 2),
			});
			expect(w.claude.calls()[1].id).toBe(OTHER);
			renameSync(away, w.dir);
			expect(run(w, ["--questions"]).envelope.data.questions).toMatchObject([
				{ id },
			]);
		},
		TIMEOUT,
	);
});

describe("a log from before the turn and the worktree were in it", () => {
	it(
		"keeps its question open, and the answer reaches the same session",
		() => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			const file = logFile(w, w.dir);
			const [first, end] = readFileSync(file, "utf-8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line));
			const { place: _place, answer: _answer, ...oldFirst } = first;
			const { turn: _turn, ...oldEnd } = end;
			writeFileSync(file, "");
			logLines(w, w.dir, oldFirst, oldEnd);
			expect(run(w, ["--questions"]).text).toContain(id);
			run(w, [`--answer-to=${id}`, "--answer=Old"], {
				during: turn(w, 2, "Done."),
			});
			const [one, two] = w.claude.calls();
			expect(two.id).toBe(one.id);
			expect(run(w, ["--questions"]).text).not.toContain(id);
		},
		TIMEOUT,
	);
});

describe("a damaged log", () => {
	it(
		"names no line to delete, and one that lost a line is damaged, never another question",
		() => {
			const w = twoWorktrees();
			const turns = [
				starting(),
				asks({ turn: 1 }),
				starting({ turn: 2 }),
				asks({ turn: 2, asked: "Another?" }),
			];
			const file = logLines(w, w.second, ...turns.slice(0, 2), "{", turns[3]);
			const send = () => run(w, ["--answer-to=aaaaaaaa.1", "--answer=x"]);
			refuses(w, send(), /line 3 of .* is damaged/, 0);
			expect(JSON.stringify(send().envelope)).not.toContain("delete");
			writeFileSync(file, "");
			logLines(w, w.second, ...turns.slice(0, 2), turns[3]);
			refuses(w, send(), /line 3 of .* is damaged/, 0);
			writeFileSync(file, "");
			const old = turns.map(({ turn: _, ...line }) => line);
			logLines(w, w.second, turns[0], old[1], old[3]);
			refuses(w, send(), /line 3 of .* is damaged/, 0);
		},
		TIMEOUT,
	);
});

describe("--questions", () => {
	it(
		"lists every open question, oldest first, from any checkout, and changes nothing",
		() => {
			const w = twoWorktrees();
			logLines(w, w.dir, starting(), asks());
			const id = "bbbbbbbb-0000-4000-8000-000000000000";
			const at = "2026-12-19T09:05:00.000Z";
			logLines(
				w,
				w.second,
				starting({ id, label: "gamma s1", turn: 4 }),
				asks({ id, at, asked: ASKED }),
			);
			const before = readFileSync(logFile(w, w.dir), "utf-8");
			const list = run(w, ["--questions"], { dir: w.main, now: NOON });
			expect(list.exitCode).toBe(1);
			expect(list.text).toBe(
				[
					"2 questions wait for you",
					` 1. gamma s1 implement, asked 3 h ago, id bbbbbbbb.4, in ${w.second}`,
					" ? Which games?",
					"   1. Recent",
					"   2. Old",
					'Answer with odin run --answer-to=bbbbbbbb.4 --answer="<text>"',
					`ODIN-QUESTION ${ASKED}`,
					` 2. beta s2 implement, asked 2 h ago, id aaaaaaaa.1, in ${w.dir}`,
					" ? Which colour?",
					'Answer with odin run --answer-to=aaaaaaaa.1 --answer="<text>"',
					"ODIN-QUESTION Which colour?",
					"Working: nothing",
					"",
				].join("\n"),
			);
			expect(validate(list.envelope.data, runCommand.dataSchema)).toEqual([]);
			expect(list.envelope.data.questions[0]).toMatchObject({
				id: "bbbbbbbb.4",
				asked: ASKED,
				asked_at: at,
			});
			expect(readFileSync(logFile(w, w.dir), "utf-8")).toBe(before);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"with none: no open question, exit 0, and a session at work is named",
		() => {
			const w = twoWorktrees();
			const none = run(w, ["--questions"]);
			expect([none.exitCode, none.text]).toEqual([
				0,
				"no open question\nWorking: nothing\n",
			]);
			logLines(w, w.second, starting());
			followed(w, w.second);
			const busy = run(w, ["--questions"]);
			expect([busy.exitCode, busy.text]).toEqual([
				0,
				`no open question\nWorking: beta s2 implement, in ${w.second}\n`,
			]);
		},
		TIMEOUT,
	);

	it.each([
		[
			"a damaged line",
			[starting(), asks(), "{"],
			/second: .*line 3 of .*damaged/,
		],
		[
			"a question with no text",
			[starting(), { event: "asked", id: OTHER }],
			/second: .*line 2 of .*damaged/,
		],
		[
			"the end of another session",
			[starting(), asks({ id: "other" })],
			/second: .*line 2 of .*damaged/,
		],
		[
			"a session that no run follows",
			[starting()],
			/second: cannot tell whether beta s2 implement has asked something.*run odin run in/,
		],
	])(
		"%s is a row of its own, exit 2, beside the open questions",
		(_, lines, row) => {
			const w = twoWorktrees();
			const { id } = askedIn(w);
			logLines(w, w.second, ...lines);
			const { exitCode, envelope } = run(w, ["--questions"]);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/^cannot tell every open question/);
			const shown = envelope.diagnostics.join("\n");
			expect(shown).toMatch(row);
			expect(shown).toContain(`id ${id}`);
			expect(JSON.stringify(envelope)).not.toContain("no open question");
		},
		TIMEOUT,
	);

	it(
		"a log that cannot be opened is told too, not taken as no log",
		() => {
			const w = twoWorktrees();
			mkdirSync(logFile(w, w.second), { recursive: true });
			const { exitCode, envelope } = run(w, ["--questions"]);
			expect(exitCode).toBe(2);
			expect(envelope.diagnostics.join("\n")).toMatch(
				/second: .*steps\.jsonl cannot be read/,
			);
		},
		TIMEOUT,
	);

	it(
		"a question whose worktree is gone is named as such, and cannot be answered",
		() => {
			const w = twoWorktrees();
			logLines(w, w.second, starting(), asks());
			git(w.main, "worktree", "remove", "--force", w.second);
			const { exitCode, text } = run(w, ["--questions"]);
			expect(exitCode).toBe(0);
			expect(text).toMatch(
				/^no open question in a worktree that is there\n.*Gone: beta s2 implement \(id aaaaaaaa\.1\).*second-/s,
			);
			refuses(
				w,
				run(w, ["--answer-to=aaaaaaaa.1", "--answer=x"]),
				/cannot be answered: its worktree .*nothing was sent/,
				0,
			);
		},
		TIMEOUT,
	);

	it(
		"goes alone",
		() => {
			const w = twoWorktrees();
			for (const other of ["--dry-run", "--feature=alpha", "--answer=x"])
				refuses(w, run(w, ["--questions", other]), /goes alone/, 0);
		},
		TIMEOUT,
	);
});
