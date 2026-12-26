// tests/answer-judge.test.mjs: judgeAnswers (skills/_shared/approval.mjs), the one place
// that says which of the gathered human answers counts for what is to be recorded. Every
// row is a list of answers and the verdict; that they are gathered from every checkout is
// tested with real ones (odin-run-consent.test.mjs, odin-run-parallel.test.mjs).

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	afterAll,
	afterEach,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { ANSWER_WINDOW_MS, judgeAnswers } from "../skills/_shared/approval.mjs";
import { marksOf } from "../skills/_shared/bound-question.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";

const HERE = realPosix(mkdtempSync(join(tmpdir(), "answer-judge-")));
afterAll(() => rmSync(HERE, { recursive: true, force: true }));
beforeEach(() => vi.stubEnv("ODIN_RUN", undefined));
afterEach(() => vi.unstubAllEnvs());

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const CLOCK = { now: NOW, windowMs: ANSWER_WINDOW_MS };
const SLICE = `${HERE}/.odin/artifacts/features/alpha/slices/01-s1.md`;
const OTHER = SLICE.replace("01-s1", "02-s2");
const ID = "abcdef01.d";
const COMMIT = "c1".repeat(20);

/** An answer `ago` minutes old, given in the calling checkout unless `place` says else. */
const answer = (ago, header, label, place = {}) => ({
	worktree: HERE,
	isNear: true,
	...place,
	last: {
		at: new Date(NOW - ago * 60_000).toISOString(),
		worktree: HERE,
		questions: [{ header, question_sha256: "a".repeat(64), answer: label }],
	},
});

/** Where the feature runs, or the main checkout for a call from a linked worktree. */
const NEAR = { isNear: true };
const FAR = { isNear: false };

/** An answer that `odin run` kept, in the feature's worktree unless `place` says else. */
const kept = (ago, label, fields = {}, place = NEAR) => {
	const { last, ...from } = answer(ago, ID, label, place);
	const decision = {
		id: ID,
		state: "accept-again",
		feature: "alpha",
		file: SLICE,
		grants: null,
		asks: "accept",
		commits: ["c1"],
		...fields,
	};
	return { ...from, last: { ...last, decision } };
};
const keptYes = (ago, decision, place) =>
	kept(ago, "1. Accept", { grants: "accept", ...decision }, place);
const keptNo = (ago, decision, place) =>
	kept(ago, "2. Request changes", decision, place);
/** As an older odin kept a no: it does not say what was asked. */
const oldNo = (ago) => keptNo(ago, { asks: undefined, commits: undefined });

const own = (ago, label, place) => answer(ago, "Result", label, place);
const pending = (ago, label, place) => answer(ago, ID, label, place);
/** A session's own answer to a question that names the file `path` and the commit. */
const named = (ago, label, place, path = SLICE) => {
	const { last, ...from } = own(ago, label, place);
	const question = `${path} at ${COMMIT.slice(0, 7)}: go on?`;
	return { ...from, last: { ...last, ...marksOf([{ question }], [{}]) } };
};
const broken = (place) => ({
	...{ worktree: HERE, isNear: true, ...place },
	problem: "cannot read it",
});

const judge = (answers, about = {}) =>
	judgeAnswers(
		answers,
		{
			artifact: SLICE,
			kind: "accept",
			isIn: (commits) => commits.includes("c1"),
			commit: COMMIT,
			bound: [],
			...about,
		},
		CLOCK,
	);

const NOT_A_YES = /which is no yes to this/;
const NOT_KEPT = /give it with odin run --answer-to=abcdef01\.d/;
const A_NO = /asks for changes/;
const OLD_COMMIT = /the commit is not one the answer was about/;

describe("the newest answer that is about what is recorded refuses it", () => {
	it.each([
		["a kept no", [keptNo(1)], NOT_A_YES],
		["a kept no of an older odin", [oldNo(1)], NOT_A_YES],
		[
			"a kept no behind an answer to something else",
			[own(1, "Old"), keptNo(2)],
			NOT_A_YES,
		],
		["a kept no after a kept yes", [keptYes(2), keptNo(1)], NOT_A_YES],
		["another choice than the yes", [kept(1, "2. Review it first")], NOT_A_YES],
		["a translated label", [kept(1, "1. Aceitar")], NOT_A_YES],
		["a yes that is not kept yet", [pending(1, "1. Accept")], NOT_KEPT],
		["a no that is not kept yet", [pending(1, "2. Request changes")], NOT_KEPT],
		[
			"one not kept yet, after a kept yes",
			[pending(1, "2. Request changes"), keptYes(2)],
			NOT_KEPT,
		],
		[
			"one not kept yet, where the feature runs",
			[pending(1, "1. Accept", NEAR)],
			NOT_KEPT,
		],
		["a no to a session, here", [own(1, "Request changes")], A_NO],
		[
			"a no to a session, after a kept yes",
			[own(1, "Request changes"), keptYes(2)],
			A_NO,
		],
		[
			"a no to a session, where the feature runs",
			[own(1, "Yes"), own(2, "Request changes", NEAR)],
			A_NO,
		],
		[
			"a no in the main checkout, after a kept yes",
			[own(1, "Request changes", NEAR), keptYes(2)],
			A_NO,
		],
		[
			"one not kept yet in the main checkout, after a kept yes",
			[pending(1, "2. Request changes", NEAR), keptYes(2)],
			NOT_KEPT,
		],
		[
			"a no that names this, wherever it was given",
			[named(1, "Request changes", FAR), named(2, "Accept"), keptYes(3)],
			A_NO,
		],
		[
			"a kept no after a session's yes",
			[own(2, "Accept"), keptNo(1)],
			NOT_A_YES,
		],
		[
			"a session's no after a session's yes",
			[own(2, "Accept", NEAR), own(1, "Request changes")],
			A_NO,
		],
		[
			"a kept no, with a session's yes to the other kind",
			[own(1, "Approve and build"), keptNo(2)],
			NOT_A_YES,
		],
		[
			"a kept no, with a yes that only lets a proof go",
			[own(1, "Accept without proof"), keptNo(2)],
			NOT_A_YES,
		],
		[
			"a kept no to this very commit, with a session's yes, such as to another slice",
			[own(1, "Accept"), keptNo(2)],
			NOT_A_YES,
		],
		[
			"a kept no of an older odin, with a session's yes",
			[own(1, "Accept"), oldNo(2)],
			NOT_A_YES,
		],
		["a kept no, with a plain Yes", [own(1, "Yes"), keptNo(2)], NOT_A_YES],
		[
			"a kept no, with a yes in the main checkout",
			[own(1, "Accept", NEAR), keptNo(2)],
			NOT_A_YES,
		],
		[
			"a kept no, with a yes that names another slice",
			[named(1, "Accept", {}, OTHER), keptNo(2)],
			NOT_A_YES,
		],
		[
			"a kept yes to another commit",
			[keptYes(1, { commits: ["c0"] })],
			OLD_COMMIT,
		],
		[
			"a kept yes that names no commit",
			[keptYes(1, { commits: undefined })],
			OLD_COMMIT,
		],
		[
			"a kept yes, with a file near that cannot be read",
			[broken(), keptYes(1)],
			/cannot read it/,
		],
	])("%s", (_, answers, note) => {
		// The order in which they are found says nothing.
		for (const list of [answers, answers.toReversed()])
			expect(judge(list)).toEqual({
				note: expect.stringMatching(note),
				isRefused: true,
			});
	});
});

describe("a yes that counts", () => {
	const labelOf = ({ last }) => last?.questions[0].answer;

	it.each([
		["a kept one", [keptYes(1)]],
		["a kept one for the whole feature", [keptYes(1, { file: null })]],
		["a kept one of an older odin", [keptYes(1, { asks: undefined })]],
		["a kept one after a kept no", [keptNo(2), keptYes(1)]],
		[
			"a kept one after a no to a session",
			[own(2, "Request changes"), keptYes(1)],
		],
		[
			"a kept one before an answer to something else",
			[own(1, "Old"), keptYes(2)],
		],
		[
			"a kept one, still in the window that gave it",
			[pending(1, "1. Accept"), keptYes(1)],
		],
		[
			"a kept one, with another feature's no",
			[keptYes(2), own(1, "Request changes", FAR)],
		],
		[
			"a kept one, with a far file that cannot be read",
			[keptYes(1), broken(FAR)],
		],
	])("%s", (_, answers) => {
		for (const list of [answers, answers.toReversed()])
			expect(labelOf(judge(list))).toBe("1. Accept");
	});

	it.each([
		["a kept no to an older commit", keptNo(2, { commits: ["c0"] })],
		["a kept no to this one", keptNo(2)],
		["another choice", kept(2, "2. Review it first")],
		["a kept yes to an older commit", keptYes(2, { commits: ["c0"] })],
		["one not kept yet", pending(2, "2. Request changes", NEAR)],
		["a no to a session", own(2, "Request changes", NEAR)],
	])("a session's own newer Accept that names this, after %s", (_, before) => {
		for (const [label, place] of [
			["Accept", {}],
			["Accept this revision (Recommended)", FAR],
		]) {
			const yes = named(1, label, place);
			for (const list of [
				[yes, before],
				[before, yes],
			])
				expect(labelOf(judge(list))).toBe(label);
		}
	});

	it.each([
		["with nothing else", []],
		[
			"with a no to the approval",
			[keptNo(2, { asks: "approve", contracts: { [SLICE]: "" } })],
		],
		["with a no to another slice", [keptNo(2, { file: OTHER })]],
		["with a no to another feature", [keptNo(2, { feature: "beta" })]],
		["with a no that is too old", [keptNo(16)]],
		[
			"with a choice how a step goes on",
			[kept(2, "1. Resume the session", { asks: undefined })],
		],
		[
			"with a newer no to another slice",
			[named(0, "Request changes", {}, OTHER)],
		],
	])("a session's own that names this, %s", (_, others) => {
		expect(labelOf(judge([named(1, "Accept"), ...others]))).toBe("Accept");
	});
});

describe("no answer to just this is one that is missing, and nothing is recorded", () => {
	const NONE = /^no answer of the developer in the last 15 min/;
	const LATE = /the last one was given at .*too long ago/;

	it.each([
		["no answer", [], NONE],
		["a late kept one", [keptYes(16)], LATE],
		["a late own one", [named(16, "Accept")], LATE],
		["an own yes that names nothing", [own(1, "Accept")], NONE],
		["a yes that is no word of Odin's", [named(1, "Yes")], NONE],
		["an own yes to another slice", [named(1, "Accept", {}, OTHER)], NONE],
		["an own yes to the other kind", [named(1, "Approve")], NONE],
		["another decision", [keptYes(1, { file: OTHER }, {})], NONE],
		["how a step goes on", [pending(1, "1. Resume the session")], NONE],
		["an overlap question", [answer(1, "abcdef01.o", "1. Start anyway")], NONE],
		["a no elsewhere that names nothing", [own(1, "No", FAR)], NONE],
	])("%s", (_, answers, note) => {
		expect(judge(answers)).toEqual({
			note: expect.stringMatching(note),
			isRefused: true,
			isMissing: true,
		});
	});

	it("a yes given before the contract was approved", () => {
		const yes = [named(5, "Accept")];
		const since = (ago) => ({ since: NOW - ago * 60_000 });
		expect(judge(yes, since(6)).last).toBeDefined();
		expect(judge(yes, since(4)).isMissing).toBe(true);
	});

	it("a file near that cannot be read may be a no: no question is given", () => {
		expect(judge([broken()])).toEqual({
			note: expect.stringMatching(/^cannot read it: .* delete it, then ask/),
			isRefused: true,
		});
	});
});

describe("the way on that a refusal names", () => {
	it.each([
		["a kept no", [keptNo(1)]],
		["one not kept yet", [pending(1, "1. Accept")]],
	])("%s: never odin run inside a session that it started", (_, answers) => {
		expect(judge(answers).note).toMatch(/start odin run/);
		vi.stubEnv("ODIN_RUN", "1");
		const { note } = judge(answers);
		expect(note).toMatch(/end this step/);
		expect(note).not.toMatch(/start odin run|--answer-to/);
	});
});

describe("an approval", () => {
	const file = `${HERE}/.odin/artifacts/designs/contract.md`;
	mkdirSync(dirname(file), { recursive: true });
	const approve = { kind: "approve", artifact: file };
	const about = (contracts, fields = {}) => ({
		...{ feature: null, asks: "approve", contracts, ...fields },
	});

	it("is of the contracts that were named, at their text", () => {
		writeFileSync(file, "one\n");
		const yes = (contracts) =>
			judge(
				[kept(1, "1. Approve", about(contracts, { grants: "approve" }), {})],
				approve,
			);
		expect(yes({ [file]: "one\n" }).last).toBeDefined();
		expect(yes({ [file]: "two\n" })).toMatchObject({
			note: expect.stringMatching(/the contract changed after the answer/),
			isRefused: true,
		});
		expect(yes({ [OTHER]: "one\n" }).isMissing).toBe(true);
	});

	it.each([
		"Approve",
		"Approve and build",
		"Approve without the build",
		"Approve the slice (Recommended)",
	])("%s in a session's panel lifts an approval of an older text", (label) => {
		writeFileSync(file, "one\n");
		const old = about({ [file]: "two\n" }, { grants: "approve" });
		const before = kept(2, "1. Approve", old, {});
		const said = (word) => judge([named(1, word, {}, file), before], approve);
		expect(said(label).last).toBeDefined();
		expect(said("Accept").isRefused).toBe(true);
		expect(judge([own(1, label), before], approve).isRefused).toBe(true);
	});

	it("a no is about those contracts too, and one that names none about any", () => {
		const no = (contracts) => judge([keptNo(1, about(contracts), {})], approve);
		expect(no({ [file]: "two\n" }).isRefused).toBe(true);
		expect(no(undefined).isRefused).toBe(true);
		expect(no({ [OTHER]: "two\n" }).isMissing).toBe(true);
	});
});
