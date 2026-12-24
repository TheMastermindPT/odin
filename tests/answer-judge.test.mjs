// tests/answer-judge.test.mjs: judgeAnswers (skills/_shared/approval.mjs), the one place
// that says which of the gathered human answers counts for what is to be recorded. Every
// row is a list of answers and the verdict; that they are gathered from every checkout is
// tested with real ones (odin-run-consent.test.mjs, odin-run-parallel.test.mjs).

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ANSWER_WINDOW_MS, judgeAnswers } from "../skills/_shared/approval.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";

const HERE = realPosix(mkdtempSync(join(tmpdir(), "answer-judge-")));
afterAll(() => rmSync(HERE, { recursive: true, force: true }));

const NOW = Date.parse("2026-12-23T12:00:00.000Z");
const CLOCK = { now: NOW, windowMs: ANSWER_WINDOW_MS };
const SLICE = `${HERE}/.odin/artifacts/features/alpha/slices/01-s1.md`;
const OTHER = SLICE.replace("01-s1", "02-s2");
const ID = "abcdef01.d";

/** An answer `ago` minutes old, given in the calling checkout unless `place` says else. */
const answer = (ago, header, label, place = {}) => ({
	worktree: HERE,
	isHere: true,
	isNear: true,
	...place,
	last: {
		at: new Date(NOW - ago * 60_000).toISOString(),
		worktree: HERE,
		questions: [{ header, question_sha256: "a".repeat(64), answer: label }],
	},
});

const NEAR = { isHere: false };
const FAR = { isHere: false, isNear: false };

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
const broken = (place) => ({
	...{ worktree: HERE, isHere: true, isNear: true, ...place },
	problem: "cannot read it",
});

const judge = (answers, { isShared = false, ...about } = {}) =>
	judgeAnswers(
		{ answers, isShared },
		{
			artifact: SLICE,
			kind: "accept",
			isIn: (commits) => commits.includes("c1"),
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
		// The order in which they are found says nothing, nor do several features.
		for (const list of [answers, answers.toReversed()])
			for (const isShared of [false, true])
				expect(judge(list, { isShared })).toEqual({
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
			for (const isShared of [false, true])
				expect(labelOf(judge(list, { isShared }))).toBe("1. Accept");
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
	])("a session's own, %s", (_, others) => {
		expect(labelOf(judge([own(1, "Yes"), ...others]))).toBe("Yes");
	});
});

describe("no proof, and nothing that refuses", () => {
	it.each([
		["no answer", [], /^no human answer in the last 15 min/],
		[
			"a late kept one",
			[keptYes(16)],
			/the last one was given at .*too long ago/,
		],
		[
			"a late own one",
			[own(16, "Yes")],
			/the last one was given at .*too long ago/,
		],
		["a session's answer elsewhere", [own(1, "Yes", NEAR)], /^no human answer/],
		[
			"another decision",
			[keptYes(1, { file: OTHER }, {})],
			/to another decision/,
		],
		["how a step goes on", [pending(1, "1. Resume the session")], /how a step/],
		[
			"an overlap question",
			[answer(1, "abcdef01.o", "Start anyway")],
			/overlap question/,
		],
		["a file here that cannot be read", [broken()], /cannot read it/],
	])("%s", (_, answers, note) => {
		expect(judge(answers)).toEqual({ note: expect.stringMatching(note) });
	});

	it("a session's own answer beside several features", () => {
		expect(judge([own(1, "Yes")], { isShared: true })).toEqual({
			note: expect.stringMatching(
				/^several features run here, and no answer is kept for alpha/,
			),
		});
	});
});

describe("an approval", () => {
	const file = `${HERE}/contract.md`;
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
		expect(yes({ [OTHER]: "one\n" }).note).toMatch(/to another decision/);
	});

	it("a no is about those contracts too, and one that names none about any", () => {
		const no = (contracts) => judge([keptNo(1, about(contracts), {})], approve);
		expect(no({ [file]: "two\n" }).isRefused).toBe(true);
		expect(no(undefined).isRefused).toBe(true);
		expect(no({ [OTHER]: "two\n" }).isRefused).toBeUndefined();
	});
});
