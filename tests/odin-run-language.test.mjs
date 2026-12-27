// tests/odin-run-language.test.mjs: what a developer can do to a run of `odin run` that is
// under way: say the language they speak (src/run-language.ts), and change the contract
// while a question waits. The real `claude` is never called (helpers/fake-claude.mjs).

import { spawn } from "node:child_process";
import { cpSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { toEnvelope } from "../src/contract.ts";
import { humanAnswerAt } from "../src/human-answer.ts";
import { runCommand, runFeature } from "../src/run.ts";
import { CHANGED_NOTE } from "../src/run-answer.ts";
import { fakeClaude } from "./helpers/fake-claude.mjs";
import {
	approved,
	commit,
	S1,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
import { commonDirOf, git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(240_000);
const { temp, clean } = temps("odin-run-language-");
afterEach(clean);

const BIN = fileURLToPath(new URL("../bin/odin", import.meta.url));

/** Slice s1 of feature alpha, approved and not built, in a linked worktree. */
const toBuild = () => {
	const root = temp();
	const { dir: main } = world(root, { build: false });
	git(main, "switch", "-q", "main");
	const dir = `${root}/linked`;
	git(main, "worktree", "add", "-q", dir, "feat/s1");
	withRunner(main);
	cpSync(`${main}/node_modules`, `${dir}/node_modules`, { recursive: true });
	return { main, dir, claude: fakeClaude(`${root}/bin`) };
};

/** The envelope of `odin run ...args`; `during` is one function per wait. */
const run = (w, args = [], during = []) => {
	const left = [...during];
	const end = Date.now() + scaled(60_000);
	const outcome = runFeature(args, {
		cwd: w.dir,
		env: w.claude.env,
		say: () => {},
		now: Date.now,
		sleep: () => {
			if (Date.now() > end) throw new Error("the test: still waiting");
			left.shift()?.();
			Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
		},
	});
	return toEnvelope(runCommand, outcome).envelope;
};

/** The session's turn number `nth`, which ends with `message`. */
const turn = (w, nth, message) => [
	() => w.claude.called(nth),
	() => w.claude.end(message),
];

const ask = (question, ...labels) =>
	`ODIN-QUESTION ${JSON.stringify({ questions: [{ question, options: labels.map((label) => ({ label })) }] })}`;

const keptLabel = (w) =>
	humanAnswerAt(`${w.main}/${S1}`, w.dir, Date.now()).last.questions[0].answer;

const told = ({ args }) => args[args.indexOf("--append-system-prompt") + 1];

describe("the language the developer speaks", () => {
	it(
		"is told to every session and turn until another is given, and is in no file of the repository",
		() => {
			const w = toBuild();
			run(w, [], turn(w, 1));
			const question = ask("どの試合ですか？", "最近の試合", "古い試合");
			run(w, ["--language", "日本語"], turn(w, 2, question));
			run(w, ["--answer=古い試合"], turn(w, 3));
			expect(keptLabel(w)).toBe("古い試合");
			run(w, ["--language=français (Canada)"], turn(w, 4));

			const [before, first, second, other] = w.claude.calls();
			const japanese = "The developer's language is 日本語:";
			expect(told(before)).not.toContain("language");
			expect(told(first)).toContain(japanese);
			// An answer counts by the number of its option (said-answers.mjs).
			expect(told(first)).toMatch(
				/`data\.question`.*its header, the order of its options and the number of each/,
			);
			expect(told(first)).not.toContain("stay in English");
			expect(told(second)).toContain(japanese);
			expect(second.prompt).toContain("\n\n古い試合\n\n");
			expect(second.prompt).toContain(japanese);
			expect(told(other)).toContain("language is français (Canada):");
			expect(told(other)).not.toContain("日本語");
			expect(git(w.dir, "status", "--porcelain")).toBe("");
		},
		TIMEOUT,
	);

	it(
		"survives the real command line: the question it prints, and the answer it is given",
		async () => {
			const w = toBuild();
			const start = (...args) => {
				const child = spawn(process.execPath, [BIN, "run", ...args], {
					cwd: w.dir,
					env: w.claude.env,
				});
				let out = "";
				child.stdout.setEncoding("utf-8").on("data", (part) => {
					out += part;
				});
				child.stderr.resume();
				return new Promise((done) => child.once("close", () => done(out)));
			};
			const first = start("--language=日本語");
			w.claude.called(1);
			w.claude.end(ask("どの試合ですか？", "最近の試合", "古い試合"));
			const shown = await first;
			expect(shown).toContain(" ? どの試合ですか？\n   1. 最近の試合\n");
			const [to] = /--answer-to=\S+/.exec(shown);
			const second = start(to, "--answer=どの試合ですか？: 最近の試合");
			w.claude.called(2);
			w.claude.end();
			await second;
			const [one, two] = w.claude.calls();
			expect(told(one)).toContain("日本語");
			expect(two.prompt).toContain("\n\nどの試合ですか？: 最近の試合\n\n");
			expect(keptLabel(w)).toBe("最近の試合");
		},
		TIMEOUT,
	);

	it.each([
		[
			"a space that does not break, shown as a plain one",
			["Continuer\u00a0?", "Oui\u00a0!"],
			"Continuer ?: Oui !",
		],
		[
			"an accent written as two characters",
			["Lequel ?", "Récent"],
			"Re\u0301cent",
		],
	])(
		"a label is matched in spite of %s",
		(_, [question, label], answer) => {
			const w = toBuild();
			run(w, [], turn(w, 1, ask(question, label, "Non")));
			run(w, [`--answer=${answer}`], turn(w, 2));
			expect(keptLabel(w)).toBe(label);
		},
		TIMEOUT,
	);

	it(
		"is not taken over by a worktree made again at the same path",
		() => {
			const w = toBuild();
			run(w, ["--language=日本語"], turn(w, 1));
			git(w.main, "worktree", "remove", "--force", w.dir);
			git(w.main, "worktree", "add", "-q", w.dir, "feat/s1");
			run(w, [], turn(w, 2));
			const [first, second] = w.claude.calls();
			expect(told(first)).toContain("日本語");
			expect(told(second)).not.toContain("language");
		},
		TIMEOUT,
	);

	it(
		"must be one line with a name; a dry run keeps nothing",
		() => {
			const w = toBuild();
			for (const bad of ["", " ", "French\nand more", "x".repeat(101)])
				expect(run(w, [`--language=${bad}`]).summary).toMatch(
					/--language takes the name of a language/,
				);
			run(w, ["--dry-run", "--language=French"]);
			expect(existsSync(join(commonDirOf(w.dir), "odin", "run"))).toBe(false);
		},
		TIMEOUT,
	);
});

describe("the contract changes while a question waits", () => {
	const revised = (how) => sliceText().replaceAll("It works.", how);
	const approve = (w, how) => approved(w.main, S1, revised(how), ["parse-v1"]);
	const asked = () => {
		const w = toBuild();
		run(w, [], turn(w, 1, ask("Which games?", "Recent", "Old")));
		return w;
	};
	const build = (w) => {
		const tests = 'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n';
		commit(w.dir, "tests/a.test.mjs", tests, "s1 tests");
		commit(w.dir, "src/a.mjs", "export const a = 1;\n", "s1");
	};

	it(
		"approved before the answer: the same session goes on, and the run with it",
		() => {
			const w = asked();
			approve(w, "It works twice.");
			const answer = `--answer=Which games?: Old\n${CHANGED_NOTE}`;
			const { data } = run(
				w,
				[answer],
				[
					() => w.claude.called(2),
					() => {
						build(w);
						w.claude.end();
					},
				],
			);
			const [one, two] = w.claude.calls();
			expect(two.id).toBe(one.id);
			expect(keptLabel(w)).toBe("Old");
			expect(data.state).toBe("review-or-accept");

			// Built and not accepted, then changed: the gates of that commit still count.
			approve(w, "It works again.");
			expect(run(w).data.state).toBe("review-or-accept");
			expect(w.claude.calls()).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"an acceptance that was asked for before the approval is refused, one asked for after it is recorded",
		() => {
			const w = toBuild();
			const accepted = () => recordAcceptance(`${w.main}/${S1}`, "HEAD", w.dir);
			// The question that Odin prints for the contract of now.
			const question = () =>
				`ODIN-QUESTION ${JSON.stringify({ questions: [accepted().question] })}`;
			run(
				w,
				[],
				[
					() => w.claude.called(1),
					() => build(w),
					() => w.claude.end(question()),
				],
			);
			approve(w, "It works twice.");
			run(w, ["--answer=1. Accept"], turn(w, 2, question()));
			expect(accepted()).toMatchObject({
				decision: "refused",
				question: { header: expect.stringMatching(/\.q$/) },
			});
			run(w, ["--answer=1. Accept"], turn(w, 3));
			expect(accepted().decision).toBe("recorded");
		},
		TIMEOUT,
	);

	it("the guide gives the note word by word", () => {
		const guide = new URL(
			"../skills/_shared/odin-commands.md",
			import.meta.url,
		);
		expect(readFileSync(guide, "utf-8")).toContain(`\`${CHANGED_NOTE}\``);
	});

	it(
		"not approved: the session goes on all the same, and the run stops only after it",
		() => {
			const w = asked();
			put(w.main, S1, revised("It works twice."));
			const { data } = run(w, ["--answer=Old"], turn(w, 2));
			expect(w.claude.calls()).toHaveLength(2);
			expect(data.state).toBe("re-approve");
		},
		TIMEOUT,
	);
});
