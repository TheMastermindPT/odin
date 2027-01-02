// tests/question-room.test.mjs: who gets the room in a question that is too long
// (src/waiver-text.ts, src/question-notes.ts): what the developer has to judge first, then
// the tests that failed, then what passes without the code, and last what never ran. And
// what is said when a question, or the list it names, cannot be made. The length and the
// binding are in long-questions.test.mjs.

import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import { waiverQuestion } from "../src/accept-gate.ts";
import { decisionOf, planAt } from "../src/run-decision.ts";
import { accept, on } from "./helpers/accept-fixtures.mjs";
import {
	approved,
	commit,
	INTENT,
	intentText,
	passedAt,
	preflightAt,
	S1,
	sliceText,
	world,
	writtenSlice,
} from "./helpers/next-fixtures.mjs";
import { run, twoWorktrees } from "./helpers/run-window.mjs";
import { answerTo } from "./helpers/said-yes.mjs";
import { commonDirOf, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(180_000);
const { temp, clean } = temps("odin-question-room-");
afterEach(clean);

const LIMIT = 1_600;
const WHY = "the payment service is not on this computer";
const PLACE = {
	file: "/r/.odin/artifacts/features/shop/slices/02-orders.md",
	commit: "0123456789abcdef0123456789abcdef01234567",
	lists: "/r/.git/odin/unproven",
};
const TITLE = "keeps the order that the customer placed when payment is late";
const FAILURE = "expected status paid, got pending";

/** The missing proof of `id`, `waivable` with `told`, in the test file number `file`. */
const proof = (id, { waivable = "unmade", told, file = 1, contract } = {}) => {
	const own = contract ?? "orders-v1";
	const test = `packages/storefront/checkout/tests/orders-${file}.test.ts::${id}: ${TITLE}`;
	return {
		what: `${own} ${id}: no red`,
		name: `${own} ${id} (${test}) (red)`,
		run: "odin reprove-red",
		waivable,
		...(told === undefined ? {} : { told }),
		about: { contract: own, test, behaviours: [id] },
	};
};
const proofs = (count, fields = () => ({}), from = 1) =>
	Array.from({ length: count }, (_, i) =>
		proof(`B${i + from}`, { file: (i % 3) + 1, ...fields(i) }),
	);
const failing = (count) =>
	proofs(count, () => ({ waivable: "red", told: FAILURE }));

const ask = (missing, notes = [], place = PLACE) => {
	const text = waiverQuestion({ ...place, decisionNotes: notes }, missing, WHY)
		.question.question;
	expect(text.length).toBeLessThanOrEqual(LIMIT);
	return text;
};
const STAKE = "If the application uses it, this proof does not count.";
const noteOf = (path, used = "src/app.ts") =>
	`\`${path}\` was written over the base as test support, as the contract says. ${STAKE} Mentioned in: ${used}`;

describe("the notes in a long question", () => {
	it("one note stands whole beside 11 proofs that never ran", () => {
		const note = noteOf("src/testing/server.ts");
		expect(ask(proofs(11), [note])).toContain(note);
	});

	it("none loses its consequence while a milder list has room", () => {
		const notes = [1, 2, 3, 4].map((n) =>
			noteOf(`src/testing/server-${n}.ts`, `src/app-${n}.ts`),
		);
		const text = ask(
			proofs(60, (i) => ({ file: i })),
			notes,
		);
		for (const note of notes) expect(text).toContain(note);
	});

	it("many of one kind still name what they are about and what is at stake", () => {
		const paths = Array.from(
			{ length: 8 },
			(_, i) => `src/testing/help-${i}.ts`,
		);
		const used = Array.from({ length: 10 }, (_, i) => `src/pages/page-${i}.ts`);
		const notes = paths.map((path) => noteOf(path, used.join(", ")));
		const text = ask([...failing(4), ...proofs(60, undefined, 5)], notes);
		for (const path of paths) expect(text).toContain(`\`${path}\``);
		expect(text).toContain(STAKE);
		for (const n of [1, 2, 3, 4]) expect(text).toContain(`B${n}`);
		expect(text).toContain("are cut");
	});

	it("a note is never cut inside a name in backticks", () => {
		const note = `The file \`src/${"deep/".repeat(60)}one.ts\` is new.`;
		const text = ask(failing(12), [note, note.replace("one", "two")]);
		expect(text.split("`").length % 2).toBe(1);
	});
});

describe("the failures in a long question", () => {
	it("all 8 are named, with file and failure, beside one that never ran", () => {
		const failed = proofs(8, (i) => ({
			waivable: "red",
			told: `${FAILURE} for order ${i + 1}, on line ${i + 40} of the test`,
		}));
		const text = ask([...failed, proof("B9")]);
		for (let n = 1; n <= 8; n += 1)
			expect(text).toMatch(
				new RegExp(`B${n}\\b[^;]*: ${FAILURE} for order ${n},`),
			);
		for (const file of [1, 2, 3])
			expect(text).toContain(`orders-${file}.test.ts`);
		expect(text).toContain("No program has seen (1)");
	});

	it.each([10, 20, 30])(
		"none of %i is hidden while a list of what never ran is shown",
		(count) => {
			const never = proofs(40, (i) => ({ file: 100 + i }), 100);
			const text = ask([...never, ...failing(count)]);
			for (let n = 1; n <= count; n += 1)
				expect(text).toMatch(new RegExp(`\\bB${n}\\b`));
			for (const file of [1, 2, 3])
				expect(text).toContain(`orders-${file}.test.ts`);
			expect(text).toContain("No program has seen (40)");
		},
	);

	it("a test that passes without the code comes before one that never ran", () => {
		const green = proofs(30, (i) => ({ waivable: "green", file: i }));
		const text = ask([
			...proofs(40, (i) => ({ file: 100 + i }), 100),
			...green,
		]);
		expect(text).toContain("orders-0.test.ts");
		expect(text).toContain("No program has seen (40): in 40 files");
	});

	it("says that some are cut, and where they are, when not even they fit", () => {
		const text = ask(
			proofs(200, (i) => ({
				waivable: "red",
				told: FAILURE,
				file: i,
			})),
		);
		expect(text).toContain("Does not pass on this slice's own commit (200)");
		expect(text).toMatch(/and \d+ more/);
		expect(text).toMatch(
			/is in \/r\/\.git\/odin\/unproven\/\S+\.md\. Some failures or notes above are cut: read them there/,
		);
	});

	it("names the contract when two of them have the same behavior ids", () => {
		const other = proofs(12, () => ({ contract: "refunds-v2" }));
		const text = ask([...proofs(12), ...other]);
		expect(text).toContain("orders-v1 B1");
		expect(text).toContain("refunds-v2 B1");
	});

	it("an id longer than most is named, not only counted", () => {
		const id = `B-${"checkout-".repeat(7)}end`;
		const text = ask([...failing(3), ...proofs(12, undefined, 20), proof(id)]);
		expect(text).toContain("B-checkout-checkout");
	});

	it.each([
		["without a test", undefined, "orders-v1 its whole test files (red): boom"],
		["with only a test", "tests/one.test.ts::adds two", "adds two"],
	])("a failed proof of no behavior %s has a name", (_, test, said) => {
		const whole = {
			...proof("B1", { waivable: "red", told: "boom" }),
			name: "orders-v1 its whole test files (red)",
			about: { contract: "orders-v1", behaviours: [], test },
		};
		for (const failures of [1, 20]) {
			const text = ask([
				whole,
				...failing(failures),
				...proofs(40, undefined, 50),
			]);
			expect(text).toContain(said);
			expect(text).not.toMatch(/: [:;,.]/);
		}
	});

	it("has no characters that turn the reading order", () => {
		const turned = `${FAILURE} \u202egnp.exe\u2069`;
		const some = proofs(12, () => ({ waivable: "red", told: turned }));
		for (const text of [ask(some), ask(some.slice(0, 1))]) {
			expect(text).toContain("gnp.exe");
			expect(text).not.toMatch(/[\u202a-\u202e\u2066-\u2069]/);
		}
	});
});

describe("the list of a long question", () => {
	/** A slice of six behaviours whose missing proofs make a long question. */
	const owing = () => {
		const w = world(temp());
		const ids = [1, 2, 3, 4, 5, 6];
		const titleOf = (n) =>
			`B${n}: ${TITLE} ${"and it is answered ".repeat(6)}`.trim();
		const files = ["tests/one.test.ts", "tests/two.test.ts"];
		const lines = ids.map((n) =>
			files.map((file) => `Test: \`${titleOf(n)}\` in \`${file}\``),
		);
		approved(w.dir, S1, writtenSlice(lines), ["parse-v1"]);
		const tests = ids.map((n) => `it("${titleOf(n)}", () => {});\n`).join("");
		commit(w.dir, files[0], tests, "tests");
		const Y = commit(w.dir, files[1], tests, "tests");
		preflightAt(w.dir, Y, "acceptable", on(w));
		const waive = (why = WHY, at = Y) =>
			accept(w.dir, S1, "--commit", at, "--unproven", why);
		return { ...w, waive, lists: join(commonDirOf(w.dir), "odin", "unproven") };
	};

	it(
		"says what to repair when the list cannot be written",
		() => {
			const w = owing();
			put(commonDirOf(w.dir), "odin/unproven", "a file in the way");
			const { exitCode, envelope } = w.waive();
			expect(exitCode).toBe(2);
			expect(envelope.summary).toContain("cannot write the list");
			expect(envelope.summary).toContain("odin/unproven");
			expect(envelope.next).toMatch(/^none \(.*odin accept/);
		},
		TIMEOUT,
	);

	it(
		"goes once the acceptance is recorded, with those of that commit and no other slice's",
		() => {
			const w = owing();
			w.waive(`${WHY} yet`);
			const { question } = w.waive().envelope.data;
			expect(readdirSync(w.lists)).toHaveLength(2);
			const other = join(w.lists, "0123abcd-0123456789ab.md");
			put(w.lists, "0123abcd-0123456789ab.md", "another slice\n");
			answerTo(w.dir, question, "1. Accept without proof");
			expect(w.waive().exitCode).toBe(0);
			expect(existsSync(other)).toBe(true);
			expect(readdirSync(w.lists)).toHaveLength(1);
			rmSync(other);
		},
		TIMEOUT,
	);

	it(
		"stays for a question about another commit of the slice, which may be open elsewhere",
		() => {
			const w = owing();
			const { question } = w.waive().envelope.data;
			const Z = commit(w.dir, "src/z.mjs", "z\n", "more");
			preflightAt(w.dir, Z, "acceptable", on(w));
			const later = w.waive(WHY, Z).envelope.data.question.question;
			const [name] = /[0-9a-f]{8}-[0-9a-f]{12}\.md/.exec(later);
			answerTo(w.dir, question, "1. Accept without proof");
			expect(w.waive().exitCode).toBe(0);
			expect(readdirSync(w.lists)).toEqual([name]);
		},
		TIMEOUT,
	);
});

describe("an approval of many files in odin run", () => {
	const planFor = (count, name) => {
		const w = world(temp());
		passedAt(w.dir, w.Y);
		const folder = INTENT.replace("intent.md", "slices");
		const files = Array.from(
			{ length: count },
			(_, i) => `${folder}/${name(i)}.md`,
		);
		for (const file of files) put(w.dir, file, "text\n");
		const plan = {
			...planAt(w.dir, []),
			kind: "person",
			state: "re-approve",
			decision: `the developer approves ${files.join(", ")} again`,
			toApprove: files,
		};
		return { files, decide: () => decisionOf(realPosix(w.dir), plan) };
	};

	it(
		"names every file it covers, their folder once",
		() => {
			const { files, decide } = planFor(
				21,
				(i) => `${i + 10}-orders-and-refunds`,
			);
			const [{ question }] = JSON.parse(decide().asked).questions;
			expect(question.length).toBeLessThanOrEqual(LIMIT);
			expect(question).toContain("A yes covers 21 files in ");
			for (const file of files)
				expect(question).toContain(file.slice(file.lastIndexOf("/") + 1));
		},
		TIMEOUT,
	);

	it(
		"is not asked when their names do not fit, and says so",
		() => {
			const { decide } = planFor(
				40,
				(i) => `${i + 10}-${"orders-".repeat(10)}`,
			);
			expect(decide).toThrow(/do not fit in one question.*40 files/);
		},
		TIMEOUT,
	);

	it(
		"odin run then stops with the command for the first few files as the next step",
		() => {
			const w = twoWorktrees(temp());
			put(w.main, INTENT, intentText().replace("It works.", "It works well."));
			const folder = INTENT.replace("intent.md", "slices");
			const names = Array.from(
				{ length: 30 },
				(_, i) => `${folder}/${i + 10}-${"orders-".repeat(10)}s.md`,
			);
			for (const [i, name] of names.entries()) {
				const text = sliceText({ contracts: [`c${i}-v1`] });
				approved(w.main, name, text, [`c${i}-v1`]);
				put(w.main, name, text.replace("It works.", "It works well."));
			}
			const { exitCode, envelope } = run(w);
			expect(exitCode, JSON.stringify(envelope)).toBe(2);
			expect(envelope.summary).toContain("do not fit in one question");
			const files = [INTENT, names[0], names[1]];
			expect(envelope.next.split("; ").map(shellWords)).toEqual(
				files.map((file) => [
					...["odin", "approve", "check"],
					realPosix(join(w.main, file)),
				]),
			);
		},
		TIMEOUT,
	);
});
