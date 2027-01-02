// tests/odin-run.test.mjs: `odin run` moves one feature from step to step (src/run.ts).
// A fake `claude` program plays the session (helpers/fake-claude.mjs); the real one is
// never called. `during` is what happens while the runner waits: one function per wait.
// The rules behind every case: nothing starts but what `odin next` named; what a session
// asks or fails at is shown by the run itself; and nothing that cannot be read or told
// ever counts as finished.

import { spawn, spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { cycleShardId } from "../skills/_shared/cycles.mjs";
import { toEnvelope } from "../src/contract.ts";
import { humanAnswerAt } from "../src/human-answer.ts";
import { validate } from "../src/json-schema-check.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { CHANGED_NOTE } from "../src/run-answer.ts";
import { Host } from "../src/run-host.ts";
import { fakeClaude, result, text, tool } from "./helpers/fake-claude.mjs";
import {
	approved,
	commit,
	INTENT,
	originAt,
	S1,
	S2,
	short,
	sliceText,
	withRunner,
	world,
	writtenSlice,
} from "./helpers/next-fixtures.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import {
	commonDirOf,
	git,
	ignoredOdinRepo,
	put,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-");
afterEach(clean);

const BIN = fileURLToPath(new URL("../bin/odin", import.meta.url));
const HOOK = fileURLToPath(
	new URL("../hooks/approve-outward-actions.mjs", import.meta.url),
);
const LAUNCHER = fileURLToPath(
	new URL("../src/run-launch.ts", import.meta.url),
);
const MIN = 60_000;

/** Feature alpha, slice s1 approved and not built, with a linked worktree on its build
    branch, where `odin next` says /odin:implement; and the fake host. */
const toBuild = (slice = {}, intent = {}) => {
	const root = temp();
	const w = world(root, { build: false, slice, intent });
	git(w.dir, "switch", "-q", "main");
	const dir = `${root}/linked`;
	git(w.dir, "worktree", "add", "-q", dir, "feat/s1");
	withRunner(w.dir);
	cpSync(`${w.dir}/node_modules`, `${dir}/node_modules`, { recursive: true });
	return { ...w, main: w.dir, dir, claude: fakeClaude(`${root}/bin`) };
};

const slicePath = (w) => `${w.main}/${S1}`;

/** What a session that builds s1 leaves: its tests, then its code. */
const build = (w) => {
	commit(
		w.dir,
		"tests/a.test.mjs",
		'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n',
		"s1 tests",
	);
	return commit(w.dir, "src/a.mjs", "export const a = 1;\n", "s1");
};

const nap = () =>
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);

const waitFor = (isSo) => {
	const end = Date.now() + scaled(30_000);
	while (!isSo()) {
		if (Date.now() > end) throw new Error("the test: waited too long");
		nap();
	}
};

/** Thrown at the wait after the last of `during` when the run is `cut`. */
class Cut extends Error {}

/** `odin run ...args` in the world's worktree: exit code, envelope and printed lines.
    `skip(ms)` in a `during` moves the run's clock; `isCut` ends the run as a kill
    would, its session left at work. */
const run = (
	w,
	{ args = [], during = [], dir = w.dir, isCut = false, env = {} } = {},
) => {
	const said = [];
	const left = [...during];
	const end = Date.now() + scaled(60_000);
	let skipped = 0;
	const outcome = runFeature(args, {
		cwd: dir,
		env: { ...w.claude.env, ...env },
		say: (line) => said.push(line),
		now: () => Date.now() + skipped,
		sleep: () => {
			const act = left.shift();
			if (act === undefined && isCut) throw new Cut();
			if (Date.now() > end) throw new Error("the test: still waiting");
			act?.((ms) => {
				skipped += ms;
			});
			nap();
		},
	});
	const { exitCode, envelope } = toEnvelope(runCommand, outcome);
	return { exitCode, envelope, said, text: outcome.text ?? "", left };
};

/** A run killed while its session works. */
const cutOff = (w, during = [() => w.claude.called(1)]) =>
	expect(() => run(w, { during, isCut: true })).toThrow(Cut);

const runDir = (w) =>
	join(commonDirOf(w.dir), "odin", "run", cycleShardId(w.dir));
const logFile = (w) => join(runDir(w), "steps.jsonl");
const logOf = (w) =>
	readFileSync(logFile(w), "utf-8")
		.trim()
		.split("\n")
		.map((line) => JSON.parse(line));

const QUESTIONS = {
	questions: [
		{
			question: "Which games?",
			header: "Games",
			multiSelect: false,
			options: [
				{ label: "Recent", description: "how you play now" },
				{ label: "Old" },
			],
		},
	],
};
const ASKED = JSON.stringify(QUESTIONS);
const asking = (lead = "I read the spec.") =>
	`${lead}\n\nODIN-QUESTION ${ASKED}`;

describe("a whole slice", () => {
	it(
		"R1 R2 one session builds it, the gates run without one, and it stops at the acceptance",
		() => {
			const w = toBuild();
			const { exitCode, envelope, said, text } = run(w, {
				during: [
					() => {
						w.claude.called(1);
						build(w);
						w.claude.end();
					},
				],
			});
			expect(exitCode, JSON.stringify(envelope)).toBe(1);
			const [call, ...more] = w.claude.calls();
			expect(more).toEqual([]);
			expect(call).toMatchObject({
				turn: "--session-id",
				prompt: `/odin:implement ${slicePath(w)}`,
				cwd: expect.stringMatching(/linked$/),
				mark: "1",
			});
			expect(said).toEqual([
				"alpha s1: implement    started",
				" | Done.",
				expect.stringMatching(/^alpha s1: implement {4}finished, \d+ s$/),
				"alpha s1: implement    usage unknown",
				"alpha s1: preflight    running",
				"alpha s1: preflight    ok",
				"alpha s1: reprove-red  running",
				"alpha s1: reprove-red  ok",
			]);
			expect(text).toMatch(
				/^STOP: odin next cannot tell whether the candidate review of s1 .*accepts it/,
			);
			expect(envelope.data).toMatchObject({
				stopped: "person",
				state: "review-or-accept",
				id: expect.stringMatching(/^[0-9a-f]{8}\.d$/),
			});
			expect(envelope.data.steps.map((s) => s.outcome)).toEqual([
				"finished",
				"ok",
				"ok",
			]);
			expect(validate(envelope.data, runCommand.dataSchema)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a slice with tests in two files gets two reprove-red steps in a row",
		() => {
			const w = toBuild();
			const written = [
				["Test: `B1: adds` in `tests/a.test.mjs`"],
				["Test: `works` in `tests/b.test.mjs`"],
			];
			approved(w.main, S1, writtenSlice(written), ["parse-v1"]);
			const { envelope, said } = run(w, {
				during: [
					() => {
						w.claude.called(1);
						put(w.dir, "tests/b.test.mjs", 'it("works", () => {});\n');
						build(w);
						w.claude.end();
					},
				],
			});
			expect(envelope.data).toMatchObject({
				stopped: "person",
				state: "review-or-accept",
			});
			expect(said.slice(-6)).toEqual([
				"alpha s1: preflight    running",
				"alpha s1: preflight    ok",
				"alpha s1: reprove-red  running",
				"alpha s1: reprove-red  ok",
				"alpha s1: reprove-red  running",
				"alpha s1: reprove-red  ok",
			]);
		},
		TIMEOUT,
	);

	it(
		"a closing message that tells the developer to run the next command is no question: the run goes on (#89)",
		() => {
			const w = toBuild();
			const { envelope } = run(w, {
				during: [
					() => {
						w.claude.called(1);
						build(w);
						w.claude.end(
							"The slice is built.\n\nNext step: run /clear, then /odin:validate. Shall I stop here?",
						);
					},
				],
			});
			expect(envelope.data).toMatchObject({
				stopped: "person",
				state: "review-or-accept",
			});
			expect(JSON.parse(envelope.data.asked).questions[0]).toMatchObject({
				header: envelope.data.id,
				options: [
					{ label: "1. Accept" },
					{ label: "2. Review it first" },
					{ label: "3. Request changes" },
				],
			});
		},
		TIMEOUT,
	);

	it(
		"the base that was chosen over an older one is told once, before the first step it counts for",
		() => {
			const w = toBuild();
			const N = commit(w.main, "docs/n.md", "n\n", "a document");
			git(w.dir, "merge", "-q", "--ff-only", "main");
			originAt(w.main, w.X);
			const { said } = run(w, {
				during: [
					() => {
						w.claude.called(1);
						build(w);
						w.claude.end();
					},
				],
			});
			const line = `alpha s1: base         ${short(N)}, the merge-base with main; the one with origin/HEAD (${short(w.X)}) is older, and the commits between the two are not judged`;
			expect(said.filter((l) => / base /.test(l))).toEqual([line]);
			expect(said.indexOf(line)).toBe(
				said.indexOf("alpha s1: preflight    running") - 1,
			);
			expect(said.filter((l) => l.endsWith("running"))).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"an accepted slice with a later one named: it opens the design of that one, which then asks for nothing it lacks",
		() => {
			const w = toBuild({}, { later: "[s2]" });
			recordAcceptance(slicePath(w), build(w), w.main);
			const { envelope } = run(w, {
				args: ["--max-steps", "1"],
				during: [
					() => {
						w.claude.called(1);
						approved(
							w.main,
							S2,
							sliceText({ contracts: ["s2-v1"], buildBranch: "" }),
							["s2-v1"],
						);
						w.claude.end();
					},
				],
			});
			expect(w.claude.calls().map((call) => call.prompt)).toEqual([
				`/odin:design ${w.main}/${INTENT} s2`,
			]);
			expect(logOf(w)[0].label).toBe("alpha s2");
			expect(envelope.data).toMatchObject({
				stopped: "max-steps",
				next: `/odin:implement ${w.main}/${S2}`,
			});
		},
		TIMEOUT,
	);

	it(
		"nothing in a session can wait for a window: no prompt, no question tool, no push",
		() => {
			const w = toBuild();
			run(w, { during: [() => w.claude.called(1), () => w.claude.end()] });
			const [{ args }] = w.claude.calls();
			expect(args[args.indexOf("--permission-prompts") + 1]).toBe("none");
			const refused = args.slice(args.indexOf("--disallowedTools") + 1);
			expect(refused).toEqual(
				expect.arrayContaining([
					"AskUserQuestion",
					"Bash(git push *)",
					"PowerShell(git push *)",
					"Bash(gh pr create *)",
					"Bash(gh pr merge *)",
					"Bash(git -C * push)",
					"Bash(git -C * push *)",
					"Bash(gh api * -XP*)",
					"Bash(gh api * --method=*)",
					"Bash(gh api * -f *)",
					"mcp__github",
				]),
			);
			expect(args[args.indexOf("--append-system-prompt") + 1]).toContain(
				"ODIN-QUESTION",
			);
		},
		TIMEOUT,
	);

	it(
		"R3 a person's step starts nothing and says what to decide",
		() => {
			const w = toBuild();
			approved(w.main, S1, sliceText(), ["parse-v1"]);
			put(w.main, S1, sliceText({ ids: ["B1", "B2", "B3"] }));
			const { exitCode, envelope, text, said } = run(w);
			expect(exitCode).toBe(1);
			expect(envelope.data).toMatchObject({ stopped: "person", steps: [] });
			expect(text).toMatch(/^STOP: the developer re-approves or revises /);
			expect(said).toEqual([]);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"R11 --dry-run names the step and starts nothing, writes nothing",
		() => {
			const w = toBuild();
			const { exitCode, text } = run(w, { args: ["--dry-run"] });
			expect(exitCode).toBe(0);
			expect(text).toBe(
				`DRY RUN: would start a session with /odin:implement ${slicePath(w)}\n`,
			);
			expect(w.claude.calls()).toEqual([]);
			expect(existsSync(runDir(w))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"--max-steps stops before the next step, and bad values are refused",
		() => {
			const w = toBuild();
			const { exitCode, text } = run(w, {
				args: ["--max-steps", "1"],
				during: [
					() => {
						w.claude.called(1);
						build(w);
						w.claude.end();
					},
				],
			});
			expect(exitCode).toBe(1);
			expect(text).toMatch(
				/^STOP: 1 step ran \(--max-steps\); next is odin preflight/,
			);
			for (const bad of ["0", "-1", "x", "1.5"])
				expect(run(w, { args: [`--max-steps=${bad}`] }).exitCode).toBe(2);
		},
		TIMEOUT,
	);
});

describe("R4 a question of a session is shown and answered where odin run runs", () => {
	const asked = (words = asking()) => {
		const w = toBuild();
		const first = run(w, {
			during: [() => w.claude.called(1), () => w.claude.end(words)],
		});
		return { w, first };
	};

	it(
		"the run stops with it, readable and as the input of AskUserQuestion",
		() => {
			const { w, first } = asked();
			const { exitCode, envelope, text, said } = first;
			const id = `${w.claude.calls()[0].id.slice(0, 8)}.1`;
			expect(exitCode).toBe(1);
			expect(said.at(-2)).toMatch(/implement {4}asked, \d+ s$/);
			expect(said.at(-1)).toMatch(/implement {4}usage unknown$/);
			expect(said.join("\n")).not.toContain("Which games?");
			expect(envelope.data).toMatchObject({
				stopped: "question",
				asked: ASKED,
			});
			expect(validate(envelope.data, runCommand.dataSchema)).toEqual([]);
			expect(text).toBe(
				[
					`STOP: alpha s1 implement has a question for you (id ${id}); nothing goes on until it is answered`,
					" ? Which games?",
					"   1. Recent: how you play now",
					"   2. Old",
					`Answer with odin run --answer-to=${id} --answer="<text>"`,
					`ODIN-QUESTION ${ASKED}`,
					"",
				].join("\n"),
			);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"the answer goes to the same session, which goes on, and the run with it",
		() => {
			const { w } = asked();
			const { envelope, said } = run(w, {
				args: ["--answer", 'Recent; "déjà vu", n’est-ce pas ?'],
				during: [
					() => {
						w.claude.called(2);
						build(w);
						w.claude.end();
					},
				],
			});
			const [one, two] = w.claude.calls();
			expect(two).toMatchObject({ turn: "--resume", id: one.id, mark: "1" });
			expect(two.prompt).toContain('\n\nRecent; "déjà vu", n’est-ce pas ?\n\n');
			expect(one.prompt).toBe(`/odin:implement ${slicePath(w)}`);
			expect(two.prompt).toContain("ODIN-QUESTION {");
			expect(two.prompt).toMatch(/No tech lead's session can be asked now/);
			expect(said[0]).toBe("alpha s1: implement    goes on with your answer");
			expect(envelope.data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	it(
		"an answer of several lines in a file reaches the session whole",
		() => {
			const { w } = asked();
			const file = `${temp()}/answer.txt`;
			writeFileSync(file, `Old\r\n${CHANGED_NOTE}\r\n`);
			run(w, {
				args: [`--answer-file=${file}`],
				during: [
					() => {
						w.claude.called(2);
						build(w);
						w.claude.end();
					},
				],
			});
			const [, two] = w.claude.calls();
			expect(two.prompt).toContain(`\n\nOld\n${CHANGED_NOTE}\n\n`);
		},
		TIMEOUT,
	);

	it(
		"without an answer, the next run shows it again and starts nothing",
		() => {
			const { w, first } = asked();
			for (const args of [[], ["--dry-run"]]) {
				const again = run(w, { args });
				expect(again.text).toBe(first.text);
				expect(again.exitCode).toBe(1);
			}
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it.each([
		["that is no JSON", "which games?", " ? which games?"],
		["with other JSON", '{"ask":1}', ' ? {"ask":1}'],
		["of two lines", "which games?\nall of them?", " ? which games?"],
	])(
		"a question %s is shown as it came, never lost",
		(_, words, shown) => {
			const { first } = asked(`Hm.\nODIN-QUESTION: ${words}`);
			expect(first.envelope.data.stopped).toBe("question");
			expect(first.text.split("\n")[1]).toBe(shown);
		},
		TIMEOUT,
	);

	const TWO = {
		questions: [{ question: "How many?", options: [{ label: "One" }] }],
	};

	it.each([
		["over several lines", JSON.stringify(QUESTIONS, null, 2)],
		["in a code fence", `\n\`\`\`json\n${ASKED}\n\`\`\``],
	])(
		"a question %s is the same question",
		(_, words) => {
			const { first } = asked(`Hm.\nODIN-QUESTION ${words}`);
			expect(first.envelope.data.asked).toBe(ASKED);
		},
		TIMEOUT,
	);

	it(
		"one inside a sentence or a list counts, and two are both asked",
		() => {
			const { first } = asked(
				`Before I go on: ODIN-QUESTION ${ASKED}\n- ODIN-QUESTION ${JSON.stringify(TWO)}`,
			);
			expect(JSON.parse(first.envelope.data.asked).questions).toEqual([
				...QUESTIONS.questions,
				...TWO.questions,
			]);
		},
		TIMEOUT,
	);

	it(
		"what the session says before and after the question is shown too",
		() => {
			const { first } = asked(
				`A or\nB.\n\nODIN-QUESTION (for the tech lead) ${ASKED}\nNo browser here.`,
			);
			expect(first.said.slice(-6, -2)).toEqual([
				" | A or",
				" | B.",
				" |  (for the tech lead)",
				" | No browser here.",
			]);
		},
		TIMEOUT,
	);

	it(
		"a turn that fails after it asked still shows the question",
		() => {
			const w = toBuild();
			const { exitCode, envelope } = run(w, {
				during: [
					() => w.claude.called(1),
					() => w.claude.print(text(asking())),
					() =>
						w.claude.stop({
							lines: [result("API Error: 500", { is_error: true })],
						}),
				],
			});
			expect(exitCode).toBe(2);
			expect(envelope.diagnostics).toEqual(
				expect.arrayContaining(["it had asked:", " ? Which games?"]),
			);
		},
		TIMEOUT,
	);

	it(
		"while something it started still runs, the question is said already",
		() => {
			const w = toBuild();
			const { said } = run(w, {
				during: [
					() => w.claude.called(1),
					() => w.claude.print(text(asking()), result(asking())),
					() => {},
					(skip) => {
						skip(MIN);
						w.claude.print(text("Still at it.", "toolu_1"));
					},
					() => {},
					() => expect(w.claude.calls()).toHaveLength(1),
					() => w.claude.stop({ status: 0 }),
				],
			});
			const early = said.findIndex((line) => line.includes("has a question;"));
			expect(early).toBeGreaterThan(0);
			expect(said[early + 1]).toMatch(/ \? Which games\?$/);
			expect(said.filter((l) => l.includes("has a question;"))).toHaveLength(1);
		},
		TIMEOUT,
	);

	it.each([
		["Which games?: Recent", "Recent"],
		["- keep\n- drop", "other"],
		["Recent, not Old", "other"],
		["not Old", "other"],
		["Anything but:\nOld", "other"],
		["Which games?\nOld", "Old"],
		["Which games?: neither, drop Recent", "other"],
		[`Which games?: Old\n${CHANGED_NOTE}`, "Old"],
		["Which games?: Old\nNo, stop: do not use Old", "other"],
		["Which games?: Old\nWhich games?: not Old", "other"],
		["Old", "Old"],
		["Which games? = Old", "Old"],
		["Games: Old", "Old"],
		["Games: not Old", "other"],
		["Games = Old, but not now", "other"],
	])(
		"the answer %j is kept as the human answer of the worktree: %s",
		(answer, label) => {
			const { w } = asked();
			run(w, {
				args: [`--answer=${answer}`],
				during: [() => w.claude.called(2), () => w.claude.end()],
			});
			const found = humanAnswerAt(slicePath(w), w.dir, Date.now());
			expect(found.kind).toBe("usable");
			expect(found.last.questions).toMatchObject([
				{ header: "Games", answer: label },
			]);
			expect(found.last.session_id).toBe(w.claude.calls()[0].id);
		},
		TIMEOUT,
	);

	const options = [{ label: "Yes" }, { label: "No" }];
	/** A session's panel of one question for each of `named`, `[question, header]`. */
	const askedOf = (...named) => {
		const questions = named.map(([question, header]) => ({
			question,
			header,
			options,
		}));
		return asked(`ODIN-QUESTION ${JSON.stringify({ questions })}`).w;
	};
	const PAIR = [
		["A?", "First"],
		["B?", "0badc0de.q"],
	];

	it.each([
		["its text", "A?: Yes\nB?: no", ["Yes", "other"]],
		["the note after", `A?: Yes\nB?: Yes\n${CHANGED_NOTE}`, ["Yes", "Yes"]],
		["its header", "First: No\n0badc0de.q: Yes", ["No", "Yes"]],
		["an equals sign", "A? = Yes\n0badc0de.q = No", ["Yes", "No"]],
		["its own words", "First: neither of them\nB?: Yes", ["other", "Yes"]],
		["a label in words", "First: not Yes\nB?: Yes, later", ["other", "other"]],
		["two lines", "A?: Yes\nFirst: No\nB?: Yes", ["other", "Yes"]],
	])(
		"with two questions, each line is the answer to the one it names: %s",
		(_, answer, kept) => {
			const w = askedOf(...PAIR);
			run(w, {
				args: [`--answer=${answer}`],
				during: [() => w.claude.called(2), () => w.claude.end()],
			});
			const { last } = humanAnswerAt(slicePath(w), w.dir, Date.now());
			expect(last.questions.map((q) => q.answer)).toEqual(kept);
		},
		TIMEOUT,
	);

	it.each([
		["a bare label", PAIR, "Yes", "Yes"],
		["a line of no question", PAIR, "A?: Yes\nB?: Yes\nOr not", "Or not"],
		["a question left out", PAIR, "First: Yes", "0badc0de.q"],
		[
			"a header of both",
			[PAIR[0], ["B?", "First"]],
			"First: Yes\nB?: Yes",
			"First: Yes",
		],
		[
			"a header that is the text of the other",
			[
				["A?", "B?"],
				["B?", "Last"],
			],
			"B?: Yes\nLast: No",
			"A?",
		],
	])(
		"with two questions, %s is refused before the session gets anything",
		(_, questions, answer, told) => {
			const w = askedOf(...questions);
			const { exitCode, envelope } = run(w, { args: [`--answer=${answer}`] });
			expect(exitCode).toBe(2);
			expect(envelope.summary).toContain(told);
			expect(envelope.summary).toContain("nothing was sent");
			const form = envelope.diagnostics.filter((line) =>
				line.endsWith(": <the label they picked, or their own words>"),
			);
			expect(form).toHaveLength(2);
			expect(w.claude.calls()).toHaveLength(1);
			expect(humanAnswerAt(slicePath(w), w.dir, Date.now()).kind).toBe("none");
			// The question is still open, and the printed form is taken.
			run(w, {
				args: [
					`--answer=${form.map((line) => line.replace(/<.*>$/, "Yes")).join("\n")}`,
				],
				during: [() => w.claude.called(2), () => w.claude.end()],
			});
			const { last } = humanAnswerAt(slicePath(w), w.dir, Date.now());
			expect(last.questions.map((q) => q.answer)).toEqual(["Yes", "Yes"]);
		},
		TIMEOUT,
	);

	it(
		"a question before the last message still counts, one of a subagent does not",
		() => {
			const w = toBuild();
			const { envelope } = run(w, {
				during: [
					() => w.claude.called(1),
					() => w.claude.print(text(asking())),
					() => w.claude.end("My agents ended too."),
				],
			});
			expect(envelope.data.asked).toBe(ASKED);
			const other = toBuild();
			const { envelope: none } = run(other, {
				during: [
					() => other.claude.called(1),
					() => other.claude.print(text(asking(), "toolu_1")),
					() => other.claude.end(),
				],
			});
			expect(none.data.stopped).toBe("nothing-changed");
		},
		TIMEOUT,
	);

	it(
		"an answer with nobody to hear it, or none at all, is refused",
		() => {
			const w = toBuild();
			const none = run(w, { args: ["--answer", "yes"] });
			expect(none.exitCode).toBe(2);
			expect(none.envelope.summary).toMatch(/^there is no session to answer/);
			expect(run(w, { args: ["--answer", " "] }).exitCode).toBe(2);
			cutOff(w);
			const busy = run(w, { args: ["--answer", "yes"] });
			expect(busy.envelope.summary).toMatch(
				/cannot tell whether alpha s1 implement has asked something/,
			);
			expect(w.claude.calls()).toHaveLength(1);
			w.claude.end();
		},
		TIMEOUT,
	);
});

describe("R5 the same answer of odin next twice", () => {
	it(
		"a contract that cannot be recorded gets one session, and a stop when that repairs nothing",
		() => {
			const w = toBuild();
			const s2 = sliceText({ contracts: ["s2-v1"], status: "in-review" });
			const again = "- **Behavior B1**: It never works.\n";
			put(w.main, S2, s2.replace("\n## Write set", `${again}\n## Write set`));
			const { envelope, text } = run(w, {
				during: [
					() => {
						w.claude.called(1);
						// A line above the fault is no repair of it.
						const file = join(w.main, S2);
						const old = readFileSync(file, "utf-8");
						writeFileSync(file, old.replace("# Slice\n", "# Slice\n\nMore.\n"));
					},
					() => w.claude.end("Done."),
				],
			});
			expect(envelope.data.stopped).toBe("nothing-changed");
			expect(text).toMatch(/^STOP: nothing changed: .*\/odin:design .*02-s2/);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"a session that recorded nothing stops the run with its last words, and can be answered",
		() => {
			const w = toBuild();
			const { exitCode, envelope, text } = run(w, {
				during: [
					() => w.claude.called(1),
					() => w.claude.end("Shall I use\nthe old parser?"),
				],
			});
			expect(exitCode).toBe(1);
			expect(envelope.data.stopped).toBe("nothing-changed");
			expect(text).toMatch(
				/^STOP: nothing changed: odin next still says \/odin:implement .*; the session ended with "Shall I use the old parser\?"\. To answer it: odin run --answer-to=\w{8}\.1 --answer/,
			);
			expect(w.claude.calls()).toHaveLength(1);
			const [to] = /--answer-to=\S+/.exec(text);
			run(w, {
				args: [to, "--answer", "yes"],
				during: [() => w.claude.called(2), () => w.claude.end()],
			});
			const [one, two] = w.claude.calls();
			expect(two.id).toBe(one.id);
		},
		TIMEOUT,
	);
});

describe("R6 a session that did not end well is never finished", () => {
	it.each([
		[
			"an error of the API",
			{ lines: [result("API Error: 500", { is_error: true })] },
			/API Error: 500/,
		],
		["no result", { lines: [], status: 0 }, /it was cut off, exit 0/],
		[
			"an exit code after a good result",
			{ lines: [result("Done.")], status: 3 },
			/exit 3/,
		],
		[
			"a line cut in the middle",
			{ lines: ['{"type":"result","subtype":"succ'], status: 143 },
			/it was cut off, exit 143/,
		],
		[
			"what it printed on stderr",
			{ lines: [], stderr: "No conversation found" },
			/No conversation found/,
		],
	])(
		"%s: its own message, exit 2, and the next run starts anew",
		(_, told, message) => {
			const w = toBuild();
			const { exitCode, envelope, said } = run(w, {
				during: [() => w.claude.called(1), () => w.claude.stop(told)],
			});
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(message);
			expect(envelope.summary).toMatch(/run odin run again/);
			expect(envelope.diagnostics.join()).toMatch(/claude --resume [\w-]{36}/);
			expect(said.join("\n")).not.toContain("finished");
			run(w, { during: [() => w.claude.called(2), () => w.claude.end()] });
			const [one, two] = w.claude.calls();
			expect(two.turn).toBe("--session-id");
			expect(two.id).not.toBe(one.id);
		},
		TIMEOUT,
	);

	it(
		"R9 no claude on PATH says the fix",
		() => {
			const w = toBuild();
			w.claude.env.PATH = w.claude.noClaude;
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^there is no claude command on PATH: install Claude Code/,
			);
		},
		TIMEOUT,
	);
});

describe("what a session does is said while it works", () => {
	it(
		"its words, at most every two minutes, and never a subagent's",
		() => {
			const w = toBuild();
			const { said } = run(w, {
				during: [
					() => w.claude.called(1),
					() => w.claude.print(text("I read the\nspec.")),
					() => w.claude.print(text("One.")),
					() => w.claude.print(text("Two."), text("Not me.", "toolu_1")),
					(skip) => skip(2 * MIN),
					() => {},
					() => w.claude.end(),
				],
			});
			expect(said.filter((line) => line.includes("·"))).toEqual([
				"alpha s1: implement    · I read the spec.",
				"alpha s1: implement    · Two.",
			]);
		},
		TIMEOUT,
	);

	it(
		"a command that was refused, at once",
		() => {
			const w = toBuild();
			const { said } = run(w, {
				during: [
					() => w.claude.called(1),
					() =>
						w.claude.print({
							type: "system",
							subtype: "permission_denied",
							tool_name: "Bash",
							message:
								"Permission to use Bash with command git push has been denied.",
						}),
					() => w.claude.end(),
				],
			});
			expect(said).toContain(
				"alpha s1: implement    refused: Permission to use Bash with command git push has been denied.",
			);
		},
		TIMEOUT,
	);

	it(
		"no sign of it for five minutes: one line each time, with the last thing it did",
		() => {
			const w = toBuild();
			const { said } = run(w, {
				during: [
					() => w.claude.called(1),
					() => w.claude.print(tool("Bash", { description: "Run the tests" })),
					() => {},
					(skip) => skip(4 * MIN),
					(skip) => skip(MIN),
					() => {},
					(skip) => skip(5 * MIN),
					() => {},
					() => w.claude.end(),
				],
			});
			const line =
				"alpha s1: implement    no sign of it for 5 min; the last thing it did: Bash: Run the tests";
			expect(said.filter((l) => l.includes("no sign"))).toEqual([line, line]);
		},
		TIMEOUT,
	);
});

describe("R7 one run per worktree", () => {
	const lockWith = (w, pid) => {
		const dir = join(runDir(w), "lock");
		mkdirSync(dir, { recursive: true });
		const owner = { pid, host: hostname(), started_at: new Date() };
		writeFileSync(join(dir, "owner.json"), JSON.stringify(owner));
		return dir;
	};

	it(
		"a second one is refused while the first lives",
		() => {
			const w = toBuild();
			const lock = lockWith(w, process.pid);
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^odin: another odin run is in progress \(pid \d+\)/,
			);
			expect(envelope.diagnostics.join("\n")).toContain("lock: ");
			expect(w.claude.calls()).toEqual([]);
			expect(existsSync(lock)).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a dead one's lock is cleared, and the lock is gone after a run",
		() => {
			const w = toBuild();
			const lock = lockWith(w, 2 ** 30);
			const { exitCode, envelope } = run(w, {
				during: [() => w.claude.called(1), () => w.claude.end()],
			});
			expect(exitCode).toBe(1);
			expect(envelope.diagnostics.join("\n")).toMatch(/cleared a stale lock/);
			expect(existsSync(lock)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"inside a session of odin run, another one is refused",
		() => {
			const w = toBuild();
			const { exitCode, envelope } = run(w, { env: { ODIN_RUN: "1" } });
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/started by odin run/);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("R8 after the run was killed during a step", () => {
	it(
		"its session goes on, and the next run follows it and starts no second one",
		() => {
			const w = toBuild();
			cutOff(w);
			expect(run(w, { args: ["--dry-run"] }).text).toMatch(
				/^DRY RUN: would follow the session of alpha s1 implement again/,
			);
			const { said, envelope } = run(w, {
				during: [
					() => {
						build(w);
						w.claude.end();
					},
				],
			});
			expect(said[0]).toBe("alpha s1: implement    following it again");
			expect(envelope.data.state).toBe("review-or-accept");
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"its whole process tree stopped, as a closing terminal does: the session goes on",
		async () => {
			const w = toBuild();
			const child = spawn(process.execPath, [BIN, "run"], {
				cwd: w.dir,
				env: w.claude.env,
				stdio: "ignore",
				detached: process.platform !== "win32",
			});
			const gone = new Promise((resolve) => child.once("close", resolve));
			w.claude.called(1);
			if (process.platform === "win32")
				spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)]);
			else process.kill(-child.pid, "SIGKILL");
			await gone;
			w.claude.end(asking());
			expect(run(w).envelope.data.asked).toBe(ASKED);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"a question it asked meanwhile is not missed",
		() => {
			const w = toBuild();
			cutOff(w);
			w.claude.end(asking());
			expect(run(w).envelope.data.asked).toBe(ASKED);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	/** The stream of the cut-off turn. */
	const streamOf = (w) => {
		const turns = join(runDir(w), "turns");
		const name = readdirSync(turns).find((file) => file.endsWith(".jsonl"));
		return join(turns, name);
	};

	it(
		"its process gone too: it says so, exit 2, and only a further run starts anew",
		() => {
			const w = toBuild();
			cutOff(w);
			w.claude.end();
			const file = streamOf(w);
			waitFor(() => readFileSync(file, "utf-8").includes("odin_exit"));
			writeFileSync(
				file,
				`${JSON.stringify({ type: "odin_start", pid: 2 ** 30 })}\n`,
			);
			const { exitCode, envelope } = run(w, {
				during: [(skip) => skip(2 * MIN)],
			});
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/its process is gone/);
			expect(w.claude.calls()).toHaveLength(1);
			run(w, { during: [() => w.claude.called(2), () => w.claude.end()] });
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	/** A cut-off run whose launcher was killed while its session works on. */
	const withoutLauncher = () => {
		const w = toBuild();
		cutOff(w);
		const [first] = readFileSync(streamOf(w), "utf-8").split("\n");
		process.kill(JSON.parse(first).pid, "SIGKILL");
		return w;
	};

	it(
		"only the process behind the session died: it is followed to its end, and none starts beside it",
		() => {
			const w = withoutLauncher();
			const { envelope } = run(w, {
				during: [
					(skip) => skip(3 * MIN),
					(skip) => skip(3 * MIN),
					() => w.claude.end(asking()),
					(skip) => skip(3 * MIN),
				],
			});
			expect(envelope.data.asked).toBe(ASKED);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"a clock that jumped, so that it seems older than the last boot, starts none either",
		() => {
			const w = withoutLauncher();
			const [line] = logOf(w);
			writeFileSync(logFile(w), `${JSON.stringify({ ...line, since: 1 })}\n`);
			const { envelope } = run(w, {
				during: [
					(skip) => skip(3 * MIN),
					() => w.claude.end(asking()),
					(skip) => skip(3 * MIN),
				],
			});
			expect(envelope.data.asked).toBe(ASKED);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"and when claude agents cannot say whether it works, nothing starts, also not next time",
		() => {
			const w = withoutLauncher();
			const list = join(dirname(w.dir), "bin", "agents.txt");
			writeFileSync(list, "not JSON");
			for (const _ of [1, 2]) {
				const { exitCode, envelope } = run(w, {
					during: [(skip) => skip(3 * MIN)],
				});
				expect(exitCode).toBe(2);
				expect(envelope.summary).toMatch(/does not say whether/);
			}
			expect(w.claude.calls()).toHaveLength(1);
			w.claude.end();
		},
		TIMEOUT,
	);

	it(
		"a turn that was given up can no longer start, and one that started is not given up",
		() => {
			const w = toBuild();
			const dir = join(temp(), "turns");
			const host = new Host({ cwd: w.dir, env: w.claude.env, dir });
			const turn = { id: "00000000-0000-4000-8000-000000000000", turn: 1 };
			expect(host.claim({ ...turn, turn: 2 })).toBe(true);
			writeFileSync(
				`${host.base(turn)}.json`,
				JSON.stringify({ args: ["-p"], prompt: "", cwd: w.dir }),
			);
			expect(host.claim(turn)).toBe(true);
			const late = spawnSync(process.execPath, [LAUNCHER, host.base(turn)], {
				env: w.claude.env,
			});
			expect(late.status).not.toBe(0);
			expect(w.claude.calls()).toEqual([]);
			expect(host.claim(turn)).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"nothing a session printed stays on disk once its end is noted",
		() => {
			const w = toBuild();
			run(w, { during: [() => w.claude.called(1), () => w.claude.end()] });
			expect(readdirSync(join(runDir(w), "turns"))).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a turn that never printed a line did not start, and says so after a minute",
		() => {
			const w = toBuild();
			cutOff(w);
			w.claude.end();
			const line = logOf(w)[0];
			const id = "00000000-0000-4000-8000-000000000000";
			writeFileSync(
				logFile(w),
				`${JSON.stringify({ ...line, id, since: Date.now() })}\n`,
			);
			const { exitCode, envelope } = run(w, { during: [(skip) => skip(MIN)] });
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/it did not start/);
		},
		TIMEOUT,
	);

	it(
		"a log line that cannot be read stops it, exit 2",
		() => {
			const w = toBuild();
			cutOff(w);
			w.claude.end();
			writeFileSync(logFile(w), '{"event":"star');
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/cannot tell the last step: .*steps\.jsonl/,
			);
			expect(w.claude.calls()).toHaveLength(1);
		},
		TIMEOUT,
	);

	it(
		"each turn is told by its start and its end",
		() => {
			const w = toBuild();
			run(w, {
				during: [() => w.claude.called(1), () => w.claude.end(asking())],
			});
			run(w, {
				args: ["--answer", "Old"],
				during: [() => w.claude.called(2), () => w.claude.end()],
			});
			const times = logOf(w).map((l) => l.at);
			expect(new Set(times).size).toBe(times.length);
			expect(logOf(w).map((l) => [l.event, l.turn, l.outcome])).toEqual([
				["starting", 1, undefined],
				["asked", 1, undefined],
				["starting", 2, undefined],
				["ended", 2, "finished"],
			]);
		},
		TIMEOUT,
	);
});

describe("the approval hook in a session of odin run", () => {
	const askFor = (w, env) =>
		spawnSync(process.execPath, [HOOK], {
			cwd: w.dir,
			env: { ...w.claude.env, ...env },
			encoding: "utf-8",
			input: JSON.stringify({
				hook_event_name: "PreToolUse",
				tool_name: "Bash",
				tool_input: { command: "git push origin HEAD" },
				cwd: w.dir,
				session_id: "s",
			}),
		});

	it(
		"never asks there, and still asks everywhere else",
		() => {
			const w = toBuild();
			const inRun = askFor(w, { ODIN_RUN: "1" });
			expect([inRun.status, inRun.stdout]).toEqual([0, ""]);
			const outside = askFor(w, {});
			expect(
				JSON.parse(outside.stdout).hookSpecificOutput.permissionDecision,
			).toBe("ask");
		},
		TIMEOUT,
	);
});

describe("the tech lead a session may ask", () => {
	/** What a session is told, and what the run says, with these sessions open. */
	const toldWith = (sessions) => {
		const w = toBuild();
		const file = join(dirname(w.dir), "bin", "agents.txt");
		const rows = sessions?.(w);
		writeFileSync(file, rows === undefined ? "not JSON" : JSON.stringify(rows));
		const { said } = run(w, {
			during: [() => w.claude.called(1), () => w.claude.end()],
		});
		const [{ args }] = w.claude.calls();
		return {
			told: args[args.indexOf("--append-system-prompt") + 1],
			said: said.filter((line) => line.includes("tech lead")),
		};
	};
	const other = () => ignoredOdinRepo(temp());
	/** A session that runs: this test's own process stands for it. */
	const live = (name, cwd) => ({ name, cwd, pid: process.pid });
	/** The pid of a process that has ended. */
	const deadPid = () => spawnSync(process.execPath, ["-e", "0"]).pid;

	it(
		"is the open session of this repository with that name, not another project's",
		() => {
			const { told, said } = toldWith((w) => [
				live("beta tech lead", other()),
				live("odin Tech Lead", w.main),
				live("odin tech-lead s1 implement", w.dir),
				live("a worker", w.dir),
				{},
			]);
			expect(told).toContain('the open session named "odin Tech Lead"');
			expect(said).toEqual([
				"alpha s1: implement    its tech lead is odin Tech Lead",
			]);
		},
		TIMEOUT,
	);

	it(
		"a listed session whose process is gone is no lead, whatever its name",
		() => {
			const name = "demo tech lead";
			const { told, said } = toldWith((w) => [
				{ name, cwd: w.main, kind: "background", status: "blocked" },
				{ name: "old tech lead", cwd: w.main, pid: deadPid() },
				live(name, w.main),
			]);
			expect(told).toContain(`the open session named "${name}"`);
			expect(said).toEqual([`alpha s1: implement    its tech lead is ${name}`]);
		},
		TIMEOUT,
	);

	it(
		"two that run: names both, with their folders, and how to settle it",
		() => {
			const { said } = toldWith((w) => [
				live("tech lead", w.main),
				live("old tech lead", w.dir),
			]);
			expect(said).toHaveLength(1);
			expect(said[0]).toMatch(/"tech lead" \(pid \d+, in [^)]+\) and "/);
			expect(said[0]).toMatch(/"old tech lead" \(pid \d+, in /);
			expect(said[0]).toMatch(
				/: close one of them, or give it a name without "tech lead"$/,
			);
		},
		TIMEOUT,
	);

	it.each([
		[
			"none is open",
			(w) => [
				live("tech lead", other()),
				live("x", "/no/where"),
				{ name: "tech lead", cwd: w.main, status: "blocked" },
			],
			/no open session of this project/,
			0,
		],
		[
			"two are",
			(w) => [live("tech lead", w.main), live("old tech lead", w.dir)],
			/2 open sessions of this project/,
			1,
		],
		[
			"another project's has the same name",
			(w) => [live("tech lead", w.main), live("tech lead", other())],
			/2 open sessions are named tech lead/,
			1,
		],
		["claude agents does not say", undefined, /does not say which/, 1],
	])(
		"is nobody when %s: the question is the developer's",
		(_, sessions, why, lines) => {
			const { told, said } = toldWith(sessions);
			expect(told).toMatch(/No tech lead's session can be asked now/);
			expect(told).toMatch(why);
			expect(said).toHaveLength(lines);
		},
		TIMEOUT,
	);
});

describe("where it does not go", () => {
	it(
		"R12 a flat design is refused and nothing starts",
		() => {
			const root = temp();
			const dir = ignoredOdinRepo(root);
			approved(
				dir,
				".odin/artifacts/designs/x.md",
				sliceText({ branch: "main", buildBranch: "", contracts: ["x-v1"] }),
				["x-v1"],
			);
			const w = { dir, claude: fakeClaude(`${root}/bin`) };
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/^odin run does not take a flat design/);
			expect(envelope.summary).toContain("designs/x.md");
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"the main checkout, where the developer works",
		() => {
			const w = toBuild();
			git(w.main, "worktree", "remove", "--force", w.dir);
			git(w.main, "switch", "-q", "feat/s1");
			const { exitCode, envelope } = run(w, { dir: w.main });
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/needs a linked worktree/);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"what odin next cannot tell is passed on, exit 2",
		() => {
			const w = toBuild({ contracts: ["parse-v1", "other"] });
			const { exitCode, envelope } = run(w);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(
				/^odin next: cannot tell the contract of /,
			);
			expect(w.claude.calls()).toEqual([]);
		},
		TIMEOUT,
	);
});
