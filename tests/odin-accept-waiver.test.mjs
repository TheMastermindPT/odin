// tests/odin-accept-waiver.test.mjs: `odin accept --unproven`, the developer's own yes to a
// named gap (src/accept-gate.ts): which proofs it may stand for, what the question says,
// and whose answer counts: the newest about it, given in any worktree of the repository since
// the contract was approved. Real repositories, in-process.

import { createHash } from "node:crypto";
import { readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acceptancesOf } from "../skills/_shared/acceptance.mjs";
import { saidOf } from "../skills/_shared/answer-scope.mjs";
import { questionAt } from "../skills/_shared/bound-question.mjs";
import { waiverQuestion } from "../src/accept-gate.ts";
import { judgeBuilt, missingOf } from "../src/next-state.ts";
import { accept, EVIDENCE, on, recordsIn } from "./helpers/accept-fixtures.mjs";
import {
	commit,
	next,
	preflightAt,
	redAt,
	S1,
	short,
	world,
} from "./helpers/next-fixtures.mjs";
import { answered } from "./helpers/run-window.mjs";
import { answerTo, recordApproval } from "./helpers/said-yes.mjs";
import {
	commonDirOf,
	git,
	gitDirOf,
	put,
	status,
	temps,
} from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(180_000);
const { temp, clean } = temps("odin-accept-waiver-");
afterEach(clean);

describe("accepting without a proof, knowingly", () => {
	const WHY = "the test database is not installed";
	const owing = () => {
		const w = world(temp());
		preflightAt(w.dir, w.Y, "acceptable", on(w));
		redAt(w.dir, w.Y, "B1", on(w));
		return w;
	};
	const call = (w) => [S1, "--commit", w.Y, "--unproven", WHY];
	const YES = "1. Accept without proof";
	const NO = "2. Do not accept";
	const MINUTE = 60_000;

	/** The developer answers `label` to `question` in the window at `dir`, `ago` ms ago. */
	const answer = (dir, question, label, { ago = 0, ...given } = {}) =>
		answerTo(dir, question, label, { at: Date.now() - ago, ...given });
	/** A question that a session wrote itself. */
	const ownQuestion = (question, ...labels) => ({
		header: "Checkpoint",
		question,
		options: labels.map((label) => ({ label })),
	});

	it(
		"prints the question to ask, and records only on its own answer",
		() => {
			const w = owing();
			const asked = accept(w.dir, ...call(w));
			expect(asked.exitCode).toBe(1);
			const { question } = asked.envelope.data;
			expect(question.question).toBe(
				`Slice 01-s1 of feature alpha at commit ${short(w.Y)}: no program has seen the proof of parse-v1 B2 (red). It cannot be made here: ${WHY}. Accept the slice without it?`,
			);
			expect(question.header).toMatch(/^[0-9a-f]{8}\.q$/);
			expect(question.options.map(({ label }) => label)).toEqual([YES, NO]);
			expect(asked.envelope.next).toMatch(/^none \(/);
			// The ordinary checkpoint's yes, and a no to the real question, are no waiver.
			answer(w.dir, ownQuestion("Accept this slice?", YES), YES);
			expect(accept(w.dir, ...call(w)).envelope.data.question).toEqual(
				question,
			);
			answer(w.dir, question, NO);
			const no = accept(w.dir, ...call(w));
			expect(no.exitCode).toBe(1);
			expect(no.envelope.data.question).toBeNull();
			expect(no.envelope.data.reason).toContain(
				"does not accept it without that proof",
			);
			expect(recordsIn(w.dir)).toEqual([]);

			answer(w.dir, question, YES);
			const done = accept(w.dir, ...call(w));
			expect(done.exitCode).toBe(0);
			const unproven = { proofs: ["parse-v1 B2 (red)"], reason: WHY };
			expect(done.envelope.data.unproven).toEqual(unproven);
			const [name] = recordsIn(w.dir);
			expect(
				JSON.parse(readFileSync(join(w.dir, EVIDENCE, name), "utf-8")).unproven,
			).toEqual(unproven);
			const { data } = status(w.dir).envelope;
			expect(data.features[0].slices[0].acceptance).toMatchObject({
				state: "accepted",
				unproven,
			});
			expect(data.lines.find((l) => l.startsWith("slices:"))).toContain(
				`accepted @ ${short(w.Y)} without proof of parse-v1 B2 (red): ${WHY}`,
			);
		},
		TIMEOUT,
	);

	/** The slice, its files and its build only in a linked worktree; the developer's window
	    stands in the main checkout. The question was printed. */
	const fromWindow = () => {
		const w = owing();
		git(w.dir, "switch", "-q", "main");
		const linked = `${w.dir}-wt`;
		git(w.dir, "worktree", "add", "-q", linked, "feat/s1");
		renameSync(join(w.dir, ".odin"), join(linked, ".odin"));
		const run = () => accept(linked, ...call(w));
		const { question } = run().envelope.data;
		// Wherever they are kept: with `.odin/` ignored, that is the main checkout.
		const records = () => acceptancesOf(`${linked}/${S1}`).all;
		return { ...w, linked, run, question, records };
	};

	it(
		"in a linked worktree, the yes given in the main checkout's window counts, and the record says it was that one",
		() => {
			const w = fromWindow();
			answer(w.dir, w.question, YES, { session: "window" });
			const check = accept(w.linked, "--check", ...call(w));
			expect(check.exitCode, JSON.stringify(check.envelope)).toBe(0);
			const done = w.run();
			expect(done.exitCode, JSON.stringify(done.envelope)).toBe(0);
			const [record] = w.records();
			expect(record.provenance).toMatchObject({
				session_id: "window",
				questions: [
					{
						question_sha256: createHash("sha256")
							.update(w.question.question)
							.digest("hex"),
						answer: YES,
					},
				],
			});
			expect(record.unproven.reason).toBe(WHY);
		},
		TIMEOUT,
	);

	it(
		"nothing else counts: another question or label, a stale answer, another repository",
		() => {
			const w = fromWindow();
			const refuses = (why) => {
				const out = w.run();
				expect(out.exitCode, why).toBe(1);
				expect(out.envelope.data.question, why).toEqual(w.question);
			};
			answer(w.dir, w.question, YES, { ago: 25 * 60 * MINUTE });
			refuses("stale");
			const elsewhere = world(temp());
			answer(elsewhere.dir, w.question, YES);
			refuses("another repository");
			answer(w.dir, { ...w.question, header: "No proof" }, YES);
			refuses("a question without the id");
			answer(w.dir, { ...w.question, header: "0badc0de.q" }, YES);
			refuses("another id");
			for (const label of ["Accept", "1. Accept", "other", `${YES}, but`]) {
				answer(w.dir, w.question, label);
				refuses(`the label ${label}`);
			}
			expect(w.records()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"with an answer to it in both windows, the newest decides",
		() => {
			const w = fromWindow();
			answer(w.dir, w.question, YES, { ago: MINUTE });
			answer(w.linked, w.question, NO);
			expect(w.run().exitCode).toBe(1);
			answer(w.linked, w.question, YES, { ago: MINUTE });
			answer(w.dir, w.question, NO);
			expect(w.run().exitCode).toBe(1);
			expect(w.records()).toEqual([]);

			answer(w.linked, w.question, NO, { ago: MINUTE, session: "linked" });
			answer(w.dir, w.question, YES, { session: "window" });
			const done = w.run();
			expect(done.exitCode, JSON.stringify(done.envelope)).toBe(0);
			expect(done.envelope.data.provenance.session_id).toBe("window");
			answer(w.dir, w.question, NO, { ago: MINUTE, session: "window" });
			answer(w.linked, w.question, YES, { session: "linked" });
			expect(w.run().envelope.data.provenance.session_id).toBe("linked");
		},
		TIMEOUT,
	);

	it.each([
		["the main checkout", "the linked worktree", "dir", "linked"],
		["the linked worktree", "the main checkout", "linked", "dir"],
	])(
		"a yes in %s does not outlive changes asked for since in %s; an answer to anything else leaves it",
		(_yes, _newer, yes, newer) => {
			const w = fromWindow();
			answer(w[yes], w.question, YES);
			const changes = "Request changes";
			const other = ownQuestion("Accept this slice?", "Accept", changes);
			answer(w[newer], other, changes, { ago: -1_000 });
			const out = w.run();
			expect(out.exitCode).toBe(1);
			expect(out.envelope.data.question).toEqual(w.question);
			expect(w.records()).toEqual([]);
			answer(w[yes], w.question, YES, { ago: -2_000 });
			answer(w[newer], ownQuestion("Commit now?", "Yes"), "Yes", {
				ago: -3_000,
			});
			expect(w.run().exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it.each([
		["asks for changes to the slice ends", "alpha", "2. Request changes", 1],
		["accepts the slice itself ends", "alpha", "1. Accept", 1],
		["is about another feature leaves", "beta", "2. Request changes", 0],
	])(
		"a later decision that odin run kept in another worktree and that %s the yes",
		(_what, feature, label, exitCode) => {
			const w = fromWindow();
			const third = `${w.dir}-third`;
			git(w.dir, "worktree", "add", "-q", "-b", "third", third, "main");
			answer(w.dir, w.question, YES);
			const grants = label === "1. Accept" ? "accept" : null;
			const decision = {
				...{ id: "0badc0de.d", state: "accept", feature, file: null },
				...{ grants, asks: "accept", commits: [w.Y] },
			};
			const last = {
				at: new Date(Date.now() + 2_000).toISOString(),
				session_id: "run",
				worktree: third,
				questions: [
					{
						header: decision.id,
						question_sha256: "0".repeat(64),
						answer: label,
					},
				],
				decision,
			};
			put(gitDirOf(third), "odin/last-answer.json", JSON.stringify(last));
			expect(w.run().exitCode).toBe(exitCode);
		},
		TIMEOUT,
	);

	it(
		"a yes given before the contract that holds now was approved does not count",
		() => {
			const w = owing();
			const { question } = accept(w.dir, ...call(w)).envelope.data;
			answer(w.dir, question, YES, { ago: MINUTE });
			expect(recordApproval(w.s1, ["parse-v1"], w.dir).decision).toBe(
				"recorded",
			);
			const out = accept(w.dir, ...call(w));
			expect(out.exitCode, JSON.stringify(out.envelope)).toBe(1);
			expect(out.envelope.data.question).toEqual(question);
			expect(recordsIn(w.dir)).toEqual([]);
			answer(w.dir, question, YES);
			expect(accept(w.dir, ...call(w)).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"an answer in the main checkout that cannot be read is told, never read as a no",
		() => {
			const w = fromWindow();
			answer(w.linked, w.question, YES);
			put(gitDirOf(w.dir), "odin/last-answer.json", "{");
			const { exitCode, envelope } = w.run();
			expect(exitCode).toBe(1);
			expect(envelope.data.question).toBeNull();
			expect(envelope.data.reason).toMatch(/last-answer\.json: not JSON/);
			expect(w.records()).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a call in the main checkout counts the yes that the window of a linked worktree got",
		() => {
			const w = owing();
			const check = accept(w.dir, "--check", ...call(w));
			const { question } = check.envelope.data;
			const linked = `${w.dir}-wt`;
			git(w.dir, "worktree", "add", "-q", "-b", "other", linked, "main");
			const panel = JSON.stringify({ questions: [question] });
			answered(linked, "linked", panel, question.options[0].label);
			const { exitCode, envelope } = accept(w.dir, ...call(w));
			expect(exitCode, envelope.summary).toBe(0);
			expect(envelope.data.provenance.session_id).toBe("linked");
		},
		TIMEOUT,
	);

	it(
		"the yes is for that slice, contract, commit and gap, and is no ordinary acceptance",
		() => {
			const w = owing();
			const { question } = accept(w.dir, ...call(w)).envelope.data;
			const kept = questionAt(commonDirOf(w.dir), question.header);
			const [item] = kept.items;
			const given = { at: "now", worktree: w.dir, header: question.header };
			const answerIs = { ...given, ...kept, said: "yes" };
			const about = { artifact: w.s1, kind: kept.kind, slice: item };
			expect(saidOf(answerIs, about)).toEqual({ isYes: true });
			for (const other of [
				{ artifact: w.s1.replace("01-s1", "02-s2") },
				{ kind: "accept" },
				...["hash", "commit", "gap"].map((field) => ({
					slice: { ...item, [field]: "another" },
				})),
			])
				expect(saidOf(answerIs, { ...about, ...other })).toBeNull();
		},
		TIMEOUT,
	);

	it(
		"a yes given for one commit does not cover the next",
		() => {
			const w = owing();
			const { question } = accept(w.dir, ...call(w)).envelope.data;
			answer(w.dir, question, YES);
			const Y2 = commit(w.dir, "src/a.mjs", "a\n", "more");
			preflightAt(w.dir, Y2, "acceptable", on(w));
			redAt(w.dir, Y2, "B1", on(w));
			const out = accept(w.dir, S1, "--commit", Y2, "--unproven", WHY);
			expect(out.exitCode).toBe(1);
			expect(out.envelope.data.question.question).toContain(short(Y2));
			expect(recordsIn(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it.each(["not-found", "skipped", "mixed", "failed-to-load", "flaky"])(
		"a red that came out %s cannot be waived",
		(bucket) => {
			const w = owing();
			redAt(w.dir, w.Y, "B2", { ...on(w), bucket });
			const failed = accept(w.dir, ...call(w));
			expect(failed.exitCode).toBe(1);
			expect(failed.envelope.data.question).toBeNull();
			expect(failed.envelope.data.reason).toContain("cannot stand for");
		},
		TIMEOUT,
	);

	it(
		"a preflight cannot be waived",
		() => {
			const bare = world(temp());
			expect(accept(bare.dir, ...call(bare)).envelope.data.question).toBeNull();
		},
		TIMEOUT,
	);

	const passes = (behaviour) =>
		`the test of ${behaviour} passes without this slice's code, so it does not show that the code works`;

	it(
		"a test that passes without the code is waived only by the answer to a question that says so",
		() => {
			const w = owing();
			redAt(w.dir, w.Y, "B2", { ...on(w), bucket: "passed" });
			const why = "it says what must not show, and the base shows nothing";
			const waive = () => accept(w.dir, S1, "--commit", w.Y, "--unproven", why);
			const asked = waive();
			expect(asked.exitCode).toBe(1);
			const { question } = asked.envelope.data;
			expect(question.question).toBe(
				`Slice 01-s1 of feature alpha at commit ${short(w.Y)}: ${passes("parse-v1 B2 (red)")}. The reason given: ${why}. Accept the slice without it?`,
			);
			answer(w.dir, ownQuestion("Accept this slice?", YES), YES);
			expect(waive().exitCode).toBe(1);
			expect(recordsIn(w.dir)).toEqual([]);
			answer(w.dir, question, YES);
			expect(waive().envelope.data).toMatchObject({
				decision: "recorded",
				unproven: { proofs: ["parse-v1 B2 (red)"], reason: why },
			});
			expect(next(w.dir).envelope.data.state).not.toBe("proof-failed");
		},
		TIMEOUT,
	);

	it(
		"a yes to a proof that was never made does not cover the test once it ran and passed",
		() => {
			const w = owing();
			const { question } = accept(w.dir, ...call(w)).envelope.data;
			answer(w.dir, question, YES);
			redAt(w.dir, w.Y, "B2", { ...on(w), bucket: "passed" });
			expect(accept(w.dir, ...call(w)).exitCode).toBe(1);
			expect(recordsIn(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	const PASSED = "not-red (passed)";
	const MIXED = "not-red (mixed)";
	const BROKEN = "broken (no report)";
	const UNSURE = "unsure (uncertain)";
	const bareBuilt = {
		file: S1,
		abs: S1,
		feature: "alpha",
		contract: "parse-v1",
		base: "b".repeat(40),
		candidate: "c".repeat(40),
		preflight: "odin preflight",
	};
	/** Behaviour B1, for which preflight names no call, with one test per state. */
	const bareLook = (states) => ({
		preflight: () => ({ verdict: "acceptable", where: "x", summary: "" }),
		rows: () => [],
		runs: () =>
			states.map((state, i) => ({
				kind: "red",
				test: `tests/a.test.mjs::B1: ${i}`,
				behaviour: "B1",
				state,
			})),
		behaviours: () => [{ id: "B1", kind: "red" }],
		calls: () => [],
		unnamed: () => [],
		untested: () => [],
		note: () => {},
		toDecide: () => {},
	});

	it.each([
		["proof-failed", [PASSED], ["green"]],
		["proof-failed", ["proven", PASSED], ["green"]],
		["proof-failed", [PASSED, MIXED], ["green", null]],
		["proof-failed", [MIXED, PASSED], [null, "green"]],
		["gate-broken", [BROKEN], ["unmade"]],
		["gate-broken", [BROKEN, MIXED], ["unmade", null]],
		["gate-broken", [MIXED, BROKEN], [null, "unmade"]],
		["gate-broken", [UNSURE, MIXED], ["unmade", null]],
		["gate-broken", [MIXED, UNSURE], [null, "unmade"]],
		["gate-broken", [BROKEN, PASSED], ["unmade", "green"]],
		["gate-broken", [PASSED, BROKEN], ["green", "unmade"]],
		["red-owed", ["not-red (not-found)"], ["unmade"]],
		["gate-broken", ["not-red (not-found)", BROKEN], ["unmade"]],
		["red-owed", [], ["unmade"]],
		[undefined, ["proven"], []],
	])(
		"with no planned call, each test that did not hold is owed by itself: %s for %j",
		(state, states, waivable) => {
			const look = bareLook(states);
			expect(judgeBuilt(look, bareBuilt)?.state).toBe(state);
			expect(missingOf(look, bareBuilt).map((m) => m.waivable)).toEqual(
				waivable,
			);
		},
	);

	it("the question names both tests of a behaviour when one broke and one passed without the code", () => {
		const place = { file: `${S1}`, commit: bareBuilt.candidate };
		const missing = missingOf(bareLook([BROKEN, PASSED]), bareBuilt);
		expect(waiverQuestion(place, missing, WHY).question.question).toContain(
			`the proof of parse-v1 B1 (tests/a.test.mjs::B1: 0) (red) ran and does not tell: no report, and ${passes("parse-v1 B1 (tests/a.test.mjs::B1: 1) (red)")}.`,
		);
	});

	it(
		"one question tells a missing proof from a test that passes without the code, which it says first",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "acceptable", on(w));
			redAt(w.dir, w.Y, "B2", { ...on(w), bucket: "passed" });
			const { question } = accept(w.dir, ...call(w)).envelope.data.question;
			const missing = "no program has seen the proof of parse-v1 B1 (red)";
			const passed = passes("parse-v1 B2 (red)");
			expect(question).toContain(
				`${passed}, and ${missing}. The reason given: ${WHY}.`,
			);
		},
		TIMEOUT,
	);

	it(
		"with nothing missing, no reason, or beside --evidence the flag is a broken call",
		() => {
			const w = owing();
			const both = accept(w.dir, ...call(w), "--evidence", `${S1}:1`);
			expect(both.exitCode).toBe(2);
			expect(both.envelope.summary).toContain(
				"run this call again without --evidence",
			);
			expect(
				accept(w.dir, S1, "--commit", w.Y, "--unproven", " ").exitCode,
			).toBe(2);
			redAt(w.dir, w.Y, "B2", on(w));
			const out = accept(w.dir, ...call(w));
			expect(out.exitCode).toBe(2);
			expect(out.envelope.summary).toContain("--unproven");
			expect(recordsIn(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);
});
