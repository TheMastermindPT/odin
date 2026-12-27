// tests/long-questions.test.mjs: every question that Odin writes for the dialog fits in it
// (src/question-size.ts), says what it leaves out and where that is, and stays an answer to
// one thing only: the question of `odin accept --unproven` (src/waiver-text.ts) and those of
// `odin run` (src/run-decision.ts, src/run-overlap.ts). Real repositories, in-process.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { waiverQuestion } from "../src/accept-gate.ts";
import { decisionOf, planAt } from "../src/run-decision.ts";
import { askingText } from "../src/run-host.ts";
import {
	accept,
	answer,
	EVIDENCE,
	on,
	recordsIn,
} from "./helpers/accept-fixtures.mjs";
import {
	approved,
	commit,
	passedAt,
	preflightAt,
	redAt,
	S1,
	short,
	world,
	writtenSlice,
} from "./helpers/next-fixtures.mjs";
import { commonDirOf, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(180_000);
const { temp, clean } = temps("odin-long-questions-");
afterEach(clean);

/** The dialog refused a question of 2,760 characters, and was seen to at about 2,000. */
const LIMIT = 1_600;
const YES = "Accept without proof";

const FOLDER = "packages/storefront/checkout/integration/very-long-folder-name";
const fileOf = (n) => `${FOLDER}/part-${n % 4}/orders-and-payments.test.ts`;
const titleOf = (n) =>
	`B${n}: keeps the order that the customer placed when payment number ${n} is answered late by the provider`;

/** `count` missing proofs as accept-gate reads them, with long paths and titles. */
const missingOf = (count) =>
	Array.from({ length: count }, (_, i) => {
		const test = `${fileOf(i + 1)}::${titleOf(i + 1)}`;
		return {
			what: `orders B${i + 1}: no red`,
			name: `orders B${i + 1} (${test}) (red)`,
			run: "odin reprove-red",
			waivable: "unmade",
			about: { test, behaviours: [`B${i + 1}`] },
		};
	});

const PLACE = {
	file: "/r/.odin/artifacts/features/shop/slices/02-orders.md",
	commit: "0123456789abcdef0123456789abcdef01234567",
	lists: "/r/.git/odin/unproven",
};
const WHY = "the payment service is not on this computer";
const textOf = (missing, why = WHY, place = PLACE) =>
	waiverQuestion(place, missing, why).question;

const FAILURE = "expected status paid, got pending";
/** `missing` with the proof at `at` of a test that ran and does not pass on the commit. */
const withFailed = (missing, at) =>
	missing.map((one, i) =>
		i === at ? { ...one, waivable: "red", told: FAILURE } : one,
	);

describe("the question about many missing proofs", () => {
	it.each([12, 60])("fits with %i of them, and says so", (count) => {
		const text = textOf(missingOf(count));
		expect(text.length).toBeLessThanOrEqual(LIMIT);
		expect(text).toContain("Slice 02-orders of feature shop at commit 0123456");
		expect(text).toContain(`${count} proofs are missing`);
		expect(text).toContain(WHY);
		// Each test file with its count, and where the rest is.
		for (const n of [1, 2, 3, 4])
			expect(text).toContain(
				`part-${n % 4}/orders-and-payments.test.ts (${count / 4}: B${n}, `,
			);
		expect(text).toMatch(
			/This is shortened: all of it is in \/r\/\.git\/odin\/unproven\/[0-9a-f]{8}-[0-9a-f]{12}\.md\./,
		);
		expect(text).toMatch(/\?$/);
	});

	it.each([12, 60])(
		"names a test that ran and failed first, with its failure, among %i",
		(count) => {
			const text = textOf(withFailed(missingOf(count), count - 1));
			expect(text.length).toBeLessThanOrEqual(LIMIT);
			const failed = text.indexOf("Does not pass on this slice's own commit");
			expect(failed).toBeGreaterThan(0);
			expect(failed).toBeLessThan(text.indexOf("No program has seen"));
			expect(text).toContain(`B${count} "B${count}: keeps the order`);
			expect(text).toContain(FAILURE);
			expect(text).toContain(`No program has seen (${count - 1})`);
		},
	);

	it("is another one for another set, reason or commit", () => {
		const all = missingOf(60);
		const last = { ...all[59], name: `${all[59].name} again` };
		const texts = [
			textOf(all),
			textOf([...all.slice(0, 59), last]),
			textOf(all.slice(0, 59)),
			textOf(withFailed(all, 30)),
			textOf(all, `${WHY} yet`),
			textOf(all, `${WHY} ${"and so on ".repeat(300)}one`),
			textOf(all, `${WHY} ${"and so on ".repeat(300)}two`),
			textOf(all, WHY, { ...PLACE, commit: `0123456${"f".repeat(33)}` }),
			textOf(all, WHY, { ...PLACE, decisionNotes: ["Row 2 was red."] }),
		];
		expect(new Set(texts).size).toBe(texts.length);
		for (const text of texts) expect(text.length).toBeLessThanOrEqual(LIMIT);
	});

	it("fits with a very long reason, and says that it is cut", () => {
		const why = `${WHY}: ${"it needs a real account ".repeat(200)}`;
		const text = textOf(missingOf(1), why);
		expect(text.length).toBeLessThanOrEqual(LIMIT);
		expect(text).toContain("1 proof is missing");
		expect(text).toContain(`The reason given: ${WHY}`);
		expect(text).toContain("This is shortened: ");
	});

	it("fits when everything is long and every kind of gap is there", () => {
		const kinds = ["failed", "red", "mixed", "green", "unmade", "unmade"];
		const missing = missingOf(60).map((one, i) => ({
			...one,
			waivable: kinds[i % 6],
			...(i % 6 === 4 ? {} : { told: "it went wrong 😀 ".repeat(30) }),
		}));
		const place = {
			...PLACE,
			file: `/r/features/${"f".repeat(200)}/slices/${"s".repeat(200)}.md`,
			lists: `/${"deep/".repeat(80)}unproven`,
			decisionNotes: Array.from(
				{ length: 30 },
				(_, i) => `Note ${i} ${"word ".repeat(60)}.`,
			),
		};
		const text = textOf(missing, "because ".repeat(400), place);
		expect(text.length).toBeLessThanOrEqual(LIMIT);
		expect(text.isWellFormed()).toBe(true);
		expect(text).toContain("60 proofs are missing");
		for (const said of [
			"Ran and failed (10)",
			"Does not pass on this slice's own commit (10)",
			"cannot tell whether that is this slice's own red (10)",
			"Ran and does not tell (10)",
			"does not show that the code works (10)",
			"No program has seen (10)",
		])
			expect(text).toContain(said);
	});

	it("names every proof in words, and no list, when that fits", () => {
		const [one] = missingOf(1);
		expect(textOf([one])).toBe(
			`Slice 02-orders of feature shop at commit 0123456: no program has seen the proof of ${one.name}. It cannot be made here: ${WHY}. Accept the slice without it?`,
		);
	});
});

describe("odin accept --unproven with 12 missing proofs", () => {
	const COUNT = 12;
	const all = [1, 2, 3, 4, 5, 6];
	const files = [fileOf(1), fileOf(2)];

	/** A slice of six behaviours, each with a test in two files, its preflight passed and no
	    red made. */
	const owing = () => {
		const w = world(temp());
		const lines = all.map((n) =>
			files.map((file) => `Test: \`${titleOf(n)}\` in \`${file}\``),
		);
		approved(w.dir, S1, writtenSlice(lines), ["parse-v1"]);
		const tests = all.map((n) => `it("${titleOf(n)}", () => {});\n`).join("");
		const [Y] = files
			.map((file) => commit(w.dir, file, tests, "tests"))
			.slice(-1);
		preflightAt(w.dir, Y, "acceptable", on(w));
		return { ...w, Y };
	};
	const waive = ({ dir, Y }, why = WHY) =>
		accept(dir, S1, "--commit", Y, "--unproven", why);
	const listIn = (dir, text) => {
		const [name] = /[0-9a-f]{8}-[0-9a-f]{12}\.md/.exec(text) ?? [];
		return join(commonDirOf(dir), "odin", "unproven", name ?? "none");
	};
	const provenAt = (w, n) =>
		redAt(w.dir, w.Y, `B${n}`, {
			...on(w),
			test: `${files[0]}::${titleOf(n)}`,
		});

	it(
		"asks what fits, keeps the whole list in the file it names, and records all of it on the yes",
		() => {
			const w = owing();
			const { question } = waive(w).envelope.data;
			expect(question.question.length).toBeLessThanOrEqual(LIMIT);
			expect(question.header.length).toBeLessThanOrEqual(12);
			const list = readFileSync(listIn(w.dir, question.question), "utf-8");
			for (const n of all) expect(list).toContain(titleOf(n));
			expect(list).toContain(w.Y);
			expect(list).toContain(WHY);

			answer(w.dir, question.question, YES);
			const done = waive(w);
			expect(done.exitCode, JSON.stringify(done.envelope)).toBe(0);
			const [name] = recordsIn(w.dir);
			const { unproven } = JSON.parse(
				readFileSync(join(w.dir, EVIDENCE, name), "utf-8"),
			);
			expect(unproven.reason).toBe(WHY);
			expect(unproven.proofs).toHaveLength(COUNT);
			for (const n of all)
				for (const file of files)
					expect(unproven.proofs).toContain(
						`parse-v1 B${n} (${file}::${titleOf(n)}) (red)`,
					);
		},
		TIMEOUT,
	);

	it(
		"the yes counts for that set, reason and commit only",
		() => {
			const w = owing();
			const { question } = waive(w).envelope.data;
			answer(w.dir, question.question, YES);
			expect(waive(w, `${WHY} yet`).exitCode).toBe(1);
			provenAt(w, 6);
			const other = waive(w);
			expect(other.exitCode).toBe(1);
			expect(other.envelope.data.question.question).not.toBe(question.question);
			const Z = commit(w.dir, "src/z.mjs", "z\n", "more");
			preflightAt(w.dir, Z, "acceptable", on(w));
			expect(waive({ ...w, Y: Z }).exitCode).toBe(1);
			expect(recordsIn(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a yes to the long question that an older odin asked still counts",
		() => {
			const w = owing();
			const { owed } = waive(w).envelope.data;
			expect(owed).toHaveLength(COUNT);
			const names = owed
				.map(({ what }) => what.replace(/: no red at \w+$/, " (red)"))
				.join(", ");
			const old = `Slice 01-s1 of feature alpha at commit ${short(w.Y)}: no program has seen the proof of ${names}. It cannot be made here: ${WHY}. Accept the slice without it?`;
			expect(old.length).toBeGreaterThan(LIMIT);
			answer(w.dir, old, YES);
			expect(waive(w, `${WHY} yet`).exitCode).toBe(1);
			expect(waive(w).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a yes to a shortened question of the agent's own does not count, nor does a no",
		() => {
			const w = owing();
			const { question } = waive(w).envelope.data;
			answer(
				w.dir,
				"12 proofs are missing. Accept the slice without them?",
				YES,
			);
			expect(waive(w).exitCode).toBe(1);
			answer(w.dir, question.question, "Do not accept");
			expect(waive(w).exitCode).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"a short question writes no list",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "acceptable", on(w));
			expect(waive(w).envelope.data.question).not.toBeNull();
			expect(existsSync(join(commonDirOf(w.dir), "odin", "unproven"))).toBe(
				false,
			);
		},
		TIMEOUT,
	);
});

describe("the questions of odin run", () => {
	const askedIn = (dir) => {
		const decision = decisionOf(realPosix(dir), planAt(dir, []));
		return { ...decision, ...JSON.parse(decision.asked).questions[0] };
	};
	const NOTE =
		"was written over the base as test support, and nobody checked who uses it.";
	const noted = (count) => {
		const w = world(temp());
		passedAt(w.dir, w.Y);
		const notes = Array.from(
			{ length: count },
			(_, i) => `\`src/${"deep/".repeat(12)}helper-${i}.ts\` ${NOTE}`,
		);
		redAt(w.dir, w.Y, "B1", { support_notes: notes });
		return { ...w, notes };
	};

	it(
		"an acceptance with many notes fits, says how many are left out and where they are",
		() => {
			const w = noted(40);
			const { question, id } = askedIn(w.dir);
			expect(question.length).toBeLessThanOrEqual(LIMIT);
			// They say the same of 40 files: once in full, and then as many names as fit.
			expect(question).toContain(NOTE);
			const names = w.notes.map((note) => note.slice(0, -NOTE.length - 1));
			const shown = names.filter((name) => question.includes(name)).length;
			expect(shown).toBeGreaterThan(10);
			expect(question).toContain(` and ${40 - shown} more. The notes are`);
			expect(question).toContain("odin next --get data.decision_notes");
			// A note that is not shown still makes another question.
			redAt(w.dir, w.Y, "B1", { support_notes: w.notes.slice(0, 39) });
			expect(askedIn(w.dir).id).not.toBe(id);
		},
		TIMEOUT,
	);

	it(
		"one with few notes holds each word for word",
		() => {
			const w = noted(3);
			const { question } = askedIn(w.dir);
			expect(question.endsWith(w.notes.join(" "))).toBe(true);
		},
		TIMEOUT,
	);

	it.each(["day", "night"])(
		"tells a session of the %s how long its own question may be",
		(at) => {
			expect(askingText(at).join(" ")).toContain("1600 characters");
		},
	);
});
