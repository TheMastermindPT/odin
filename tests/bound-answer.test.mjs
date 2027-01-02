// tests/bound-answer.test.mjs: whose yes an approval or an acceptance is recorded on
// (skills/_shared/bound-question.mjs, said-answers.mjs, answer-scope.mjs, approval.mjs). The
// rules behind every case: only a yes to a question that Odin printed counts, and only for
// what that question covered; a no is never lost; and nobody is asked twice for one thing.
// The real cycle hook keeps each answer.

import { spawn } from "node:child_process";
import { once } from "node:events";
import {
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { answerRecord, keepAnswer } from "../src/run-answer.ts";
import { accept, recordsIn } from "./helpers/accept-fixtures.mjs";
import {
	approved,
	commit,
	INTENT,
	odin,
	passedAt,
	preflightAt,
	redAt,
	S1,
	S2,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { answered, nightOn } from "./helpers/run-window.mjs";
import { commonDirOf, git, gitDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const HOOK = fileURLToPath(
	new URL("../hooks/record-cycle-event.mjs", import.meta.url),
);
const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-bound-answer-");
beforeEach(() => vi.stubEnv("ODIN_RUN", undefined));
afterEach(() => {
	vi.unstubAllEnvs();
	clean();
});

/** Slice s1 built and proven on feat/s1 in the linked worktree `dir`; the main checkout
    `main` holds `.odin/`, where s2 waits for its approval. */
const proven = () => {
	const root = temp();
	const w = world(root);
	const main = w.dir;
	passedAt(main, w.Y, { base: w.X });
	git(main, "switch", "-q", "main");
	const dir = `${root}/linked`;
	git(main, "worktree", "add", "-q", dir, "feat/s1");
	const s2 = put(
		main,
		S2,
		sliceText({ contracts: ["s2-v1"], status: "in-review" }),
	);
	return { ...w, main, dir, s2, s1: `${main}/${S1}` };
};

/** A panel with one question that a session wrote itself. */
const ownPanel = (question, ...labels) =>
	JSON.stringify({
		questions: [
			{
				question,
				header: "Go on",
				options: labels.map((label) => ({ label })),
			},
		],
	});

/** The panel that asks what Odin printed, changed as `change` says. */
const panelOf = (question, change = (one) => one) =>
	JSON.stringify({ questions: [change(question)] });

/** The cycle hook of window `i` gets the answer `label` to `asked`, without waiting for the
    hooks of other windows. */
const answeredNow = async (cwd, i, asked, label) => {
	const child = spawn(process.execPath, [HOOK], {
		stdio: ["pipe", "ignore", "ignore"],
	});
	child.stdin.end(
		JSON.stringify({
			hook_event_name: "PostToolUse",
			tool_name: "AskUserQuestion",
			tool_use_id: `toolu_${i}`,
			session_id: `window-${i}`,
			cwd,
			tool_input: { questions: [asked] },
			tool_response: { answers: { [asked.question]: label } },
		}),
	);
	expect(await once(child, "exit")).toEqual([0, null]);
};

const acceptS1 = (w, ...more) => accept(w.dir, S1, "--commit", w.Y, ...more);
const approveS2 = (w, ...more) =>
	odin(w.dir, ["approve", "record", S2, "--slice", "s2-v1", ...more]);

const isRecorded = ({ exitCode, envelope }) =>
	exitCode === 0 && envelope.data.decision === "recorded";

const slicesOf = (w) => `${w.main}/.odin/evidence/features/alpha/slices`;

/** Refused with exit 1 and nothing written; gives the question that was printed. */
const refused = (w, { exitCode, envelope }) => {
	expect([exitCode, envelope.status]).toEqual([1, "ok"]);
	expect(["refused", "ask"]).toContain(envelope.data.decision);
	expect(recordsIn(w.main)).toEqual([]);
	expect(existsSync(`${slicesOf(w)}/02-s2`)).toBe(false);
	return envelope.data.question;
};

/** s1 with the developer's yes to Odin's question, given in the window at `at`. */
const saidYes = (w, at = "dir") => {
	const question = refused(w, acceptS1(w));
	answered(w[at], "window", panelOf(question), "1. Accept");
	return question;
};

const CHANGES = "Request changes";

describe("an acceptance is recorded only on a yes to Odin's own question", () => {
	it(
		"with no answer it is refused with the question, whose answer then counts",
		() => {
			const w = proven();
			const question = refused(w, acceptS1(w));
			expect(question.header).toMatch(/^[0-9a-f]{8}\.q$/);
			expect(question.question).toContain("alpha/01-s1");
			expect(question.question).toContain(w.Y.slice(0, 7));
			expect(question.options.map(({ label }) => label)).toEqual([
				"1. Accept",
				"2. Request changes",
			]);
			expect(acceptS1(w, "--check").envelope.data.question).toEqual(question);
			answered(w.dir, "window", panelOf(question), "1. Accept");
			const done = acceptS1(w);
			expect(isRecorded(done), done.envelope.summary).toBe(true);
			expect(done.envelope.data.provenance.questions).toMatchObject([
				{ header: question.header, answer: "1. Accept" },
			]);
		},
		TIMEOUT,
	);

	it.each([
		["Authorize", "Build S4b: authorize?"],
		["Accept", "Do you accept alpha/01-s1 at {commit}?"],
		[
			"Accept",
			"Do you accept alpha/02-s2, which stands on alpha/01-s1 {commit}?",
		],
	])(
		"the answer %s to a session's own question, %s, records nothing",
		(label, text) => {
			const w = proven();
			const question = text.replace("{commit}", w.Y);
			answered(w.dir, "window", ownPanel(question, label, "No"), label);
			expect(refused(w, acceptS1(w)).header).toMatch(/\.q$/);
			expect(refused(w, approveS2(w)).header).toMatch(/\.q$/);
		},
		TIMEOUT,
	);

	it(
		"a header that only looks like an id of Odin's records nothing",
		() => {
			const w = proven();
			const made = (one) => ({ ...one, header: "0badc0de.q" });
			const question = refused(w, acceptS1(w));
			answered(w.dir, "window", panelOf(question, made), "1. Accept");
			refused(w, acceptS1(w));
		},
		TIMEOUT,
	);

	it(
		"the yes counts from the main checkout's window, from the worktree for a call in the main checkout, and through odin run",
		() => {
			for (const [window, call] of [
				["main", "dir"],
				["dir", "main"],
			]) {
				const w = proven();
				saidYes(w, window);
				const done = accept(w[call], S1, "--commit", w.Y);
				expect(isRecorded(done), `${window}: ${done.envelope.summary}`).toBe(
					true,
				);
			}
			const w = proven();
			const asked = panelOf(refused(w, acceptS1(w)));
			const now = Date.now();
			const askedAt = new Date(now).toISOString();
			const given = { asked, askedAt, answer: "1. Accept", now };
			const at = {
				root: w.dir,
				gitDir: gitDirOf(w.dir),
				commonDir: commonDirOf(w.dir),
			};
			keepAnswer(at, "session", answerRecord(given), asked);
			expect(isRecorded(acceptS1(w))).toBe(true);
		},
		TIMEOUT,
	);

	it.each([
		["its header", ({ header }) => `${header}: `],
		["its text and an equals sign", ({ question }) => `${question} = `],
	])(
		"a yes picked beside another question stays one when odin run gets it by %s",
		(_, nameOf) => {
			const w = proven();
			const question = refused(w, acceptS1(w));
			const [other] = JSON.parse(ownPanel("Which?", "Old")).questions;
			answered(w.main, "window", panelOf(question), "1. Accept");
			const asked = JSON.stringify({ questions: [other, question] });
			const answer = `Go on: Old\n${nameOf(question)}1. Accept`;
			const now = Date.now();
			const given = { asked, askedAt: null, answer, now };
			const at = {
				root: w.dir,
				gitDir: gitDirOf(w.dir),
				commonDir: commonDirOf(w.dir),
			};
			keepAnswer(at, "session", answerRecord(given), asked);
			const done = acceptS1(w);
			expect(isRecorded(done), done.envelope.summary).toBe(true);
		},
		TIMEOUT,
	);

	it.each([
		["translated", ["1. Bavo", "2. Zumi kelo"], "1. Bavo", true],
		["without numbers", ["Accept", "Request changes"], "Accept", true],
		["translated, the no", ["1. Bavo", "2. Zumi kelo"], "2. Zumi kelo", false],
		["translated without numbers", ["Bavo", "Zumi kelo"], "Bavo", false],
		[
			"translated without numbers in another order",
			["Zumi kelo", "Bavo"],
			"Zumi kelo",
			false,
		],
		[
			"with a number on the yes only",
			["1. Bavo", "Zumi kelo"],
			"1. Bavo",
			false,
		],
		[
			"with an option added after Odin's",
			["1. Accept", "2. Request changes", "3. Pause"],
			"1. Accept",
			true,
		],
		[
			"with the added option picked",
			["1. Accept", "2. Request changes", "3. Pause"],
			"3. Pause",
			false,
		],
		[
			"with an option put before Odin's",
			["1. Review it first", "2. Accept", "3. Request changes"],
			"1. Review it first",
			false,
		],
		[
			"in another order",
			["1. Request changes", "2. Accept"],
			"2. Accept",
			false,
		],
		[
			"with a condition on the yes",
			["1. Accept, but rename the button first", "2. Request changes"],
			"1. Accept, but rename the button first",
			false,
		],
		[
			"answered in their own words",
			["1. Accept", "2. Request changes"],
			"Accept, but rename the button first",
			false,
		],
	])(
		"Odin's question %s: the number or Odin's own word of each option decides",
		(_, labels, picked, isYes) => {
			const w = proven();
			const question = refused(w, acceptS1(w));
			const shown = (one) => ({
				...one,
				question: "Bavo ti?",
				options: labels.map((label) => ({ label })),
			});
			answered(w.main, "window", panelOf(question, shown), picked);
			expect(isRecorded(acceptS1(w))).toBe(isYes);
		},
		TIMEOUT,
	);

	it(
		"a yes to an older commit, or to a question without a note, is none; to this one it still counts",
		() => {
			const w = proven();
			const { header } = saidYes(w);
			const Z = commit(w.dir, "src/a.mjs", "export const a = 2;\n", "s1 more");
			const notes = ["The red of one row was not told apart."];
			for (const [sha, options] of [
				[Z, {}],
				[w.Y, { notes }],
			]) {
				const later = recordAcceptance(w.s1, sha, w.dir, options);
				expect(later.decision).toBe("refused");
				expect(later.question.header).not.toBe(header);
			}
			expect(recordAcceptance(w.s1, w.Y, w.dir).decision).toBe("recorded");
		},
		TIMEOUT,
	);

	it(
		"it counts for a day and not for ever, also after other answers",
		() => {
			const w = proven();
			saidYes(w);
			for (const label of ["Commit", "Wait"])
				answered(w.dir, "window", ownPanel("Commit now?", label), label);
			const hours = (n) => ({ now: Date.now() + n * 60 * 60_000 });
			const late = recordAcceptance(w.s1, w.Y, w.dir, hours(25));
			expect(late.decision).toBe("refused");
			const done = recordAcceptance(w.s1, w.Y, w.dir, hours(20));
			expect(done.decision).toBe("recorded");
		},
		TIMEOUT,
	);

	it(
		"a session of the night records nothing on it and gets no question",
		() => {
			const w = proven();
			saidYes(w);
			nightOn(w.main);
			vi.stubEnv("ODIN_RUN", "1");
			expect(refused(w, acceptS1(w))).toBe(null);
			expect(refused(w, approveS2(w))).toBe(null);
		},
		TIMEOUT,
	);
});

describe("a no is never lost", () => {
	it.each([
		["Slice 1 changes src/a.mjs. Do you accept it?", "main"],
		["Do you still accept alpha/01-s1?", "dir"],
		["Shall we go on?", "dir"],
	])(
		"%s in %s, answered Request changes after a yes: refused, also after another answer",
		(text, at) => {
			const w = proven();
			saidYes(w);
			answered(w[at], "later", ownPanel(text, "Accept", CHANGES), CHANGES);
			const again = refused(w, acceptS1(w));
			expect(again).not.toBe(null);
			answered(w[at], "later", ownPanel("Which?", "Old"), "Old");
			refused(w, acceptS1(w));
			answered(w.dir, "window", panelOf(again), "1. Accept");
			expect(isRecorded(acceptS1(w))).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a no to Odin's own question gives no question, and one to another file changes nothing",
		() => {
			const w = proven();
			const s1 = saidYes(w);
			const s2 = refused(w, approveS2(w));
			answered(w.dir, "window", panelOf(s2), "2. Request changes");
			expect(refused(w, approveS2(w))).toBe(null);
			answered(w.dir, "window", panelOf(s1), "2. Request changes");
			expect(refused(w, acceptS1(w))).toBe(null);
			answered(w.dir, "window", panelOf(s1), "1. Accept");
			answered(w.dir, "window", panelOf(s2), "2. Request changes");
			expect(isRecorded(acceptS1(w))).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a no to any question about a file ends the yes before it, whatever its text was",
		() => {
			const w = proven();
			const text = readFileSync(w.s2, "utf-8");
			const say = (label) => {
				const question = refused(w, approveS2(w));
				answered(w.dir, "window", panelOf(question), label);
			};
			say("1. Approve");
			writeFileSync(w.s2, text.replaceAll("1 -> 1", "1 -> 2"));
			say("2. Request changes");
			writeFileSync(w.s2, text.replaceAll("1 -> 1", "1 -> 3"));
			expect(refused(w, approveS2(w))).not.toBe(null);
			writeFileSync(w.s2, text);
			expect(refused(w, approveS2(w))).not.toBe(null);
			say("1. Approve");
			expect(isRecorded(approveS2(w))).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"words that they typed are no answer: asked again, and the yes before does not come back",
		() => {
			const w = proven();
			const question = saidYes(w);
			answered(w.dir, "window", panelOf(question), "looks fine, but wait");
			const { envelope } = acceptS1(w);
			expect(envelope.data.question).toEqual(question);
			expect(envelope.summary).toMatch(/an option has to be picked/);
			refused(w, acceptS1(w));
			answered(w.dir, "window", panelOf(question), "1. Accept");
			expect(isRecorded(acceptS1(w))).toBe(true);
		},
		TIMEOUT,
	);

	it.each([
		["gone", (file) => rmSync(file)],
		["no JSON", (file) => writeFileSync(file, "{")],
		["JSON of something else", (file) => writeFileSync(file, "{}")],
	])(
		"a no to a question of Odin's whose file is %s: asked again, and the yes before does not count",
		(_, spoil) => {
			for (const label of ["2. Request changes", "2. Zumi kelo"]) {
				const w = proven();
				const asked = saidYes(w);
				spoil(`${commonDirOf(w.main)}/odin/questions/${asked.header}.json`);
				const shown = (one) => ({
					...one,
					options: ["1. Accept", label].map((own) => ({ label: own })),
				});
				answered(w.dir, "window", panelOf(asked, shown), label);
				const again = refused(w, acceptS1(w));
				expect(again, label).toEqual(asked);
				answered(w.dir, "window", panelOf(again), "1. Accept");
				expect(isRecorded(acceptS1(w)), label).toBe(true);
			}
		},
		TIMEOUT,
	);

	it(
		"windows that answer at the same moment lose none of their answers",
		async () => {
			const w = proven();
			const s1 = saidYes(w);
			const s2 = refused(w, approveS2(w));
			const other = JSON.parse(ownPanel("Which?", "Old")).questions[0];
			const given = [
				[s1, "2. Request changes"],
				[s2, "2. Request changes"],
				...Array.from({ length: 6 }, () => [other, "Old"]),
			];
			await Promise.all(
				given.map(([asked, label], i) => answeredNow(w.dir, i, asked, label)),
			);
			const folder = `${commonDirOf(w.main)}/odin/answers`;
			expect(readdirSync(folder)).toHaveLength(3);
			expect(refused(w, acceptS1(w))).toBe(null);
			expect(refused(w, approveS2(w))).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"a kept answer that is damaged may be a no",
		() => {
			const w = proven();
			saidYes(w);
			const folder = `${commonDirOf(w.main)}/odin/answers`;
			writeFileSync(join(folder, "x.json"), "{");
			expect(refused(w, acceptS1(w))).toBe(null);
		},
		TIMEOUT,
	);
});

describe("one question for several files", () => {
	it(
		"intent, slice and build: one yes records both, and no other file",
		() => {
			const w = proven();
			const intent = `${w.main}/${INTENT}`;
			const text = readFileSync(intent, "utf-8");
			writeFileSync(intent, text.replace("1 -> 1", "1 -> 3"));
			const check = (...files) =>
				odin(w.dir, [
					"approve",
					"check",
					...files,
					"--slice",
					"s2-v1",
					"--build",
				]);
			const { exitCode, envelope } = check(INTENT, S1, S2);
			expect([exitCode, envelope.data.decision]).toEqual([1, "ask"]);
			expect(envelope.data.files.map(({ decision }) => decision)).toEqual([
				"ask",
				"keep",
				"ask",
			]);
			const { question } = envelope.data;
			expect(question.question).toContain("alpha/intent and alpha/02-s2");
			expect(question.question).not.toContain("alpha/01-s1");
			answered(w.main, "window", panelOf(question), "1. Approve and build");
			// A note that an approval allows changes nothing.
			const slice = readFileSync(w.s2, "utf-8");
			writeFileSync(w.s2, slice.replace("agreed.\n", "agreed.\n- a note.\n"));
			expect(isRecorded(odin(w.dir, ["approve", "record", INTENT]))).toBe(true);
			expect(isRecorded(approveS2(w))).toBe(true);
			expect(recordAcceptance(w.s1, w.Y, w.dir).decision).toBe("refused");
		},
		TIMEOUT,
	);

	it(
		"one invalid file: no question at all",
		() => {
			const w = proven();
			put(w.main, S2, "# nothing\n");
			const { exitCode, envelope } = odin(w.dir, [
				"approve",
				"check",
				INTENT,
				S2,
			]);
			expect(exitCode).toBe(1);
			expect(envelope.data).toMatchObject({
				decision: "invalid",
				question: null,
			});
		},
		TIMEOUT,
	);
});

/** How often the developer is asked: every question that Odin prints is answered. */
const developer = (w) => {
	const asked = [];
	return {
		asked,
		says: ({ envelope }, label, change) => {
			const { question } = envelope.data;
			asked.push(question.header);
			answered(w.dir, "window", panelOf(question, change), label);
		},
	};
};

/** A session puts a third option of its own under the question. */
const withPause = (one) => ({
	...one,
	options: [...one.options, { label: "3. Pause" }],
});

describe("as the guides say it, each stage asks once", () => {
	it(
		"design with its build, then the acceptance of the slice",
		() => {
			const w = proven();
			const { asked, says } = developer(w);
			const check = ["approve", "check", S2, "--slice", "s2-v1", "--build"];
			says(odin(w.dir, check), "1. Approve and build");
			answered(w.dir, "window", ownPanel("May I commit?", "Yes"), "Yes");
			expect(isRecorded(approveS2(w))).toBe(true);
			expect(odin(w.dir, check.slice(0, 3)).exitCode).toBe(0);
			expect(asked).toHaveLength(1);

			says(acceptS1(w, "--check"), "1. Accept", withPause);
			answered(w.dir, "window", ownPanel("What next?", "Plan"), "Plan");
			expect(isRecorded(acceptS1(w))).toBe(true);
			expect(asked).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"the fast lane: two slices accepted at one commit with one question",
		() => {
			const w = proven();
			const built = { contracts: ["s2-v1"], ids: ["C1"] };
			approved(w.main, S2, sliceText(built), ["s2-v1"]);
			const test = 'it("C1: adds", () => {});\n';
			const Z = commit(w.dir, "tests/c.test.mjs", test, "s2");
			const fields = { base: w.Y, slice: "s2-v1" };
			preflightAt(w.main, Z, "acceptable", fields);
			redAt(w.main, Z, "C1", {
				...fields,
				test: "tests/c.test.mjs::C1: adds",
			});
			const { asked, says } = developer(w);
			const call = ["--commit", Z];
			const check = accept(w.dir, "--check", S1, S2, ...call);
			expect(check.envelope.data, check.envelope.summary).toMatchObject({
				decision: "ready",
				slice_files: [
					expect.stringContaining("01-s1.md"),
					expect.stringContaining("02-s2.md"),
				],
			});
			says(check, "1. Accept");
			for (const file of [S1, S2]) {
				const done = accept(w.dir, file, ...call);
				expect(isRecorded(done), done.envelope.summary).toBe(true);
			}
			expect(asked).toHaveLength(1);
		},
		TIMEOUT,
	);
});

describe("what was recorded before stays", () => {
	const other = {
		asked_at: "2026-12-01T10:00:00.000Z",
		session_id: "s",
		questions: [
			{ header: "Build", question_sha256: "0".repeat(64), answer: "Authorize" },
		],
	};

	it.each([
		["no answer", { provenance: null, provenance_note: "none" }],
		["an answer to another question", { provenance: other }],
	])(
		"an acceptance and an approval with %s are as valid as ever",
		(_, origin) => {
			const w = proven();
			saidYes(w);
			acceptS1(w);
			const own = `${slicesOf(w)}/01-s1`;
			for (const name of readdirSync(own).filter((n) => n.endsWith(".json"))) {
				const file = join(own, name);
				const { provenance_note: _n, ...record } = JSON.parse(
					readFileSync(file, "utf-8"),
				);
				writeFileSync(file, JSON.stringify({ ...record, ...origin }));
			}
			const { envelope } = odin(w.dir, ["status"]);
			const [slice] = envelope.data.features[0].slices;
			expect(slice.acceptance.state).toBe("accepted");
			expect(odin(w.dir, ["approve", "check", S1]).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a text that nobody was asked about is not approved by the yes to the one before",
		() => {
			const w = proven();
			const text = readFileSync(w.s2, "utf-8");
			const question = refused(w, approveS2(w));
			answered(w.dir, "window", panelOf(question), "1. Approve");
			writeFileSync(w.s2, text.replaceAll("1 -> 1", "1 -> 2"));
			const { decision, question: next } = recordApproval(
				w.s2,
				["s2-v1"],
				w.dir,
			);
			expect(decision).toBe("ask");
			expect(next.header).not.toBe(question.header);
		},
		TIMEOUT,
	);
});
