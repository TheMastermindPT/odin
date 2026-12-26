// tests/bound-answer.test.mjs: whose yes an approval or an acceptance is recorded on
// (skills/_shared/bound-question.mjs, answer-scope.mjs, approval.mjs). The rule behind every
// case: only the answer to a question that names just this file, and for an acceptance this
// commit, counts, wherever it was given and in whatever language; with none, nothing is
// recorded and the question to ask is printed. The real cycle hook keeps each answer.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { answerRecord, keepAnswer } from "../src/run-answer.ts";
import { accept, recordsIn } from "./helpers/accept-fixtures.mjs";
import {
	commit,
	odin,
	passedAt,
	S1,
	S2,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { answered, nightOn } from "./helpers/run-window.mjs";
import { git, gitDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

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

/** A panel with the one question that a session wrote itself. */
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

const acceptS1 = (w, ...more) => accept(w.dir, S1, "--commit", w.Y, ...more);
const approveS2 = (w, ...more) =>
	odin(w.dir, ["approve", "record", S2, "--slice", "s2-v1", ...more]);

const isRecorded = ({ exitCode, envelope }) =>
	exitCode === 0 && envelope.data.decision === "recorded";

/** Refused with exit 1 and nothing written; gives the question that was printed. */
const refused = (w, { exitCode, envelope }, count = 0) => {
	expect([exitCode, envelope.status]).toEqual([1, "ok"]);
	expect(["refused", "ask"]).toContain(envelope.data.decision);
	const names = readdirSync(`${w.main}/.odin/evidence/features/alpha/slices`);
	expect(names.includes("01-s1") ? recordsIn(w.main).length : 0).toBe(count);
	expect(names).not.toContain("02-s2");
	return envelope.data.question;
};

describe("an acceptance is recorded only on a yes to this slice at this commit", () => {
	it(
		"with no answer it is refused with the question to ask, whose answer then counts",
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
			// The check before the question gives the same one, and writes nothing.
			expect(acceptS1(w, "--check").envelope.data.question).toEqual(question);
			expect(refused(w, acceptS1(w))).toEqual(question);
			answered(w.dir, "window", panelOf(question), "1. Accept");
			const done = acceptS1(w);
			expect(isRecorded(done), done.envelope.summary).toBe(true);
			expect(done.envelope.data.provenance.questions[0]).toMatchObject({
				header: question.header,
				answer: "1. Accept",
			});
		},
		TIMEOUT,
	);

	it.each([
		["Authorize", "Build S4b: authorize?"],
		["Yes", "Build S4b: authorize?"],
		["Accept", "Do you accept the colour?"],
		["Accept", "Do you accept alpha/02-s2 at {commit}?"],
		["Accept", "Do you accept beta/01-s1 at {commit}?"],
		["Accept", "Do you accept alpha/01-s1?"],
		["Yes", "Do you accept alpha/01-s1 at {commit}?"],
	])(
		"the answer %s to the question %s is none",
		(label, text) => {
			const w = proven();
			const question = text.replace("{commit}", w.Y.slice(0, 7));
			answered(w.dir, "window", ownPanel(question, label, "No"), label);
			expect(refused(w, acceptS1(w))).not.toBe(null);
			expect(recordAcceptance(w.s1, w.Y, w.dir).decision).toBe("refused");
		},
		TIMEOUT,
	);

	it(
		"the yes counts from the window of the main checkout, and from the worktree for a call in the main checkout",
		() => {
			for (const [window, call] of [
				["main", "dir"],
				["dir", "main"],
			]) {
				const w = proven();
				const question = refused(w, acceptS1(w));
				answered(w[window], "lead", panelOf(question), "1. Accept");
				const done = accept(w[call], S1, "--commit", w.Y);
				expect(isRecorded(done), `${window}: ${done.envelope.summary}`).toBe(
					true,
				);
			}
		},
		TIMEOUT,
	);

	it(
		"a translated question counts by the place of its option",
		() => {
			const translated = (one) => ({
				...one,
				question: "Aceitas o resultado?",
				options: [{ label: "Aceitar" }, { label: "Pedir mudanças" }],
			});
			const w = proven();
			const asked = panelOf(refused(w, acceptS1(w)), translated);
			answered(w.main, "window", asked, "Pedir mudanças");
			expect(refused(w, acceptS1(w))).toBe(null);
			answered(w.main, "window", asked, "Aceitar");
			expect(isRecorded(acceptS1(w))).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"other options than Odin's under its id, or typed words, are no yes",
		() => {
			const w = proven();
			const question = refused(w, acceptS1(w));
			const more = (one) => ({
				...one,
				options: [{ label: "1. Review it first" }, ...one.options],
			});
			const swapped = (one) => ({ ...one, options: one.options.toReversed() });
			for (const [change, label] of [
				[more, "1. Review it first"],
				[swapped, "2. Request changes"],
				[(one) => one, "yes, looks good"],
			]) {
				answered(w.dir, "window", panelOf(question, change), label);
				refused(w, acceptS1(w));
			}
		},
		TIMEOUT,
	);

	it(
		"one question of a session's own counts for each slice that it names, and for no other",
		() => {
			const w = proven();
			const text = `Accept alpha/01-s1 and .odin/artifacts/features/alpha/slices/02-s2.md at ${w.Y.slice(0, 9)}?`;
			answered(w.main, "window", ownPanel(text, "Accept", "No"), "Accept");
			const third = `${w.main}/${S2.replace("02-s2", "03-s3")}`;
			for (const [path, id] of [
				[w.s2, "s2-v1"],
				[third, "s3-v1"],
			]) {
				writeFileSync(path, sliceText({ contracts: [id] }));
				answered(
					w.dir,
					"other",
					ownPanel(
						`Approve alpha/${path === third ? "03-s3" : "02-s2"}?`,
						"Approve",
					),
					"Approve",
				);
				expect(recordApproval(path, [id], w.dir).decision).toBe("recorded");
			}
			// Asked once more, now that every contract is approved.
			answered(w.main, "window", ownPanel(text, "Accept", "No"), "Accept");
			const decisions = [w.s1, w.s2, third].map(
				(path) => recordAcceptance(path, w.Y, w.dir).decision,
			);
			expect(decisions).toEqual(["recorded", "recorded", "refused"]);
		},
		TIMEOUT,
	);

	it(
		"a yes to an older commit is none for the next one",
		() => {
			const w = proven();
			const old = refused(w, acceptS1(w));
			answered(w.dir, "window", panelOf(old), "1. Accept");
			const Z = commit(w.dir, "src/a.mjs", "export const a = 2;\n", "s1 more");
			const later = recordAcceptance(w.s1, Z, w.dir);
			expect(later.decision).toBe("refused");
			expect(later.question.header).not.toBe(old.header);
			expect(recordAcceptance(w.s1, w.Y, w.dir).decision).toBe("recorded");
		},
		TIMEOUT,
	);

	it(
		"a clear no refuses without a question, also after a yes and before other answers",
		() => {
			const w = proven();
			const asked = panelOf(refused(w, acceptS1(w)));
			answered(w.dir, "window", asked, "1. Accept");
			answered(w.main, "window", asked, "2. Request changes");
			expect(refused(w, acceptS1(w))).toBe(null);
			answered(w.main, "window", ownPanel("Which?", "Old"), "Old");
			expect(refused(w, acceptS1(w))).toBe(null);
		},
		TIMEOUT,
	);

	it(
		"another answer than the yes that a session's own question offered ends an earlier yes",
		() => {
			for (const label of ["Not yet", "typed words"]) {
				const w = proven();
				const text = `Accept alpha/01-s1 at ${w.Y}?`;
				const asked = ownPanel(text, "Accept", "Not yet");
				answered(w.dir, "window", asked, "Accept");
				answered(w.main, "window", asked, label);
				expect(refused(w, acceptS1(w)), label).toBe(null);
			}
		},
		TIMEOUT,
	);

	it(
		"the answer to the next question does not lose the yes",
		() => {
			const w = proven();
			const asked = panelOf(refused(w, acceptS1(w)));
			answered(w.dir, "window", asked, "1. Accept");
			for (const label of ["Commit", "Wait"])
				answered(w.dir, "window", ownPanel("Commit now?", label), label);
			expect(isRecorded(acceptS1(w))).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a note that the developer did not see makes another question",
		() => {
			const w = proven();
			const plain = recordAcceptance(w.s1, w.Y, w.dir).question;
			answered(w.dir, "window", panelOf(plain), "1. Accept");
			const notes = ["The red of one row was not told apart."];
			const noted = recordAcceptance(w.s1, w.Y, w.dir, { notes });
			expect(noted.decision).toBe("refused");
			expect(noted.question.question).toContain(notes[0]);
		},
		TIMEOUT,
	);

	it(
		"an answer that odin run gives to a session counts as one of a window",
		() => {
			const w = proven();
			const question = refused(w, acceptS1(w));
			const now = Date.now();
			const kept = answerRecord({
				asked: panelOf(question),
				askedAt: new Date(now).toISOString(),
				answer: "1. Accept",
				now,
			});
			keepAnswer({ root: w.dir, gitDir: gitDirOf(w.dir) }, "session", kept);
			expect(isRecorded(acceptS1(w))).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"a session of the night records nothing on it and gets no question",
		() => {
			const w = proven();
			const question = refused(w, acceptS1(w));
			answered(w.dir, "window", panelOf(question), "1. Accept");
			nightOn(w.main);
			vi.stubEnv("ODIN_RUN", "1");
			expect(refused(w, acceptS1(w))).toBe(null);
			expect(refused(w, approveS2(w))).toBe(null);
		},
		TIMEOUT,
	);
});

describe("an approval is recorded only on a yes to this file", () => {
	it(
		"with no answer it is refused with the question, and an answer to another question changes nothing",
		() => {
			const w = proven();
			answered(w.dir, "window", ownPanel("Approve s1?", "Approve"), "Approve");
			const question = refused(w, approveS2(w));
			expect(question.question).toContain("alpha/02-s2");
			const check = odin(w.dir, ["approve", "check", S2, "--slice", "s2-v1"]);
			expect(check.envelope.data.question).toEqual(question);
			answered(w.main, "window", panelOf(question), "1. Approve");
			expect(isRecorded(approveS2(w))).toBe(true);
		},
		TIMEOUT,
	);

	it(
		"the question that asks for the build too has two ways to say yes",
		() => {
			for (const [label, isYes] of [
				["1. Approve and build", true],
				["2. Approve without the build", true],
				["3. Request changes", false],
			]) {
				const w = proven();
				const question = refused(w, approveS2(w, "--build"));
				answered(w.dir, "window", panelOf(question), label);
				expect(isRecorded(approveS2(w)), label).toBe(isYes);
			}
		},
		TIMEOUT,
	);

	it(
		"a changed contract makes another question, a note that an approval allows does not",
		() => {
			const w = proven();
			const text = readFileSync(w.s2, "utf-8");
			const first = refused(w, approveS2(w));
			answered(w.dir, "window", panelOf(first), "1. Approve");
			writeFileSync(w.s2, text.replaceAll("1 -> 1", "1 -> 2"));
			expect(refused(w, approveS2(w)).header).not.toBe(first.header);
			writeFileSync(w.s2, text.replace("agreed.\n", "agreed.\n- a note.\n"));
			expect(isRecorded(approveS2(w))).toBe(true);
		},
		TIMEOUT,
	);
});

describe("what was recorded before stays", () => {
	it.each([
		["no answer", null],
		[
			"an answer to another question",
			{
				asked_at: "2026-12-01T10:00:00.000Z",
				session_id: "s",
				questions: [
					{
						header: "Build",
						question_sha256: "0".repeat(64),
						answer: "Authorize",
					},
				],
			},
		],
	])(
		"an acceptance and an approval with %s are as valid as ever",
		(_, provenance) => {
			const w = proven();
			answered(w.dir, "window", panelOf(refused(w, acceptS1(w))), "1. Accept");
			acceptS1(w);
			const own = `${w.main}/.odin/evidence/features/alpha/slices/01-s1`;
			for (const name of readdirSync(own).filter((n) => n.endsWith(".json"))) {
				const file = join(own, name);
				const { provenance_note: _n, ...record } = JSON.parse(
					readFileSync(file, "utf-8"),
				);
				writeFileSync(
					file,
					JSON.stringify({
						...record,
						provenance,
						...(provenance === null ? { provenance_note: "none" } : {}),
					}),
				);
			}
			const { envelope } = odin(w.dir, ["status"]);
			const [slice] = envelope.data.features[0].slices;
			expect(slice.acceptance.state).toBe("accepted");
			expect(odin(w.dir, ["approve", "check", S1]).exitCode).toBe(0);
		},
		TIMEOUT,
	);
});
