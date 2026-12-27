// tests/odin-accepted-gaps.test.mjs: the proofs an accepted slice stands without are said by
// `odin status`, by `odin next` once the slices are done and by the Evidence Card
// (src/accepted-gaps.ts): how many and which, from the acceptance record or else by the
// judgement of `odin accept` on the proof record. It is told, never asked, nothing is said
// of a contract with no line in the proof record, and the public card holds no written text.

import {
	appendFileSync,
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { readShards } from "../src/proof-show.ts";
import { answer, recordsIn } from "./helpers/accept-fixtures.mjs";
import {
	approved,
	commit,
	next,
	odin,
	passedAt,
	preflightAt,
	redAt,
	review,
	S1,
	S2,
	short,
	sliceText,
	world,
	writtenWorld,
} from "./helpers/next-fixtures.mjs";
import { answerTo, recordAcceptance } from "./helpers/said-yes.mjs";
import { commonDirOf, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

vi.mock("../src/proof-show.ts", async (original) => {
	const real = await original();
	return { ...real, readShards: vi.fn(real.readShards) };
});
// What makes the gate slow: it plans the proofs of a slice anew.
vi.mock("../skills/_shared/slice-preflight.mjs", async (original) => {
	const real = await original();
	return { ...real, runPreflight: vi.fn(real.runPreflight) };
});

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-accepted-gaps-");
afterEach(clean);

/** Slice s1 accepted at `at`, its deep-review clear. */
const accepted = (w, at = w.Y, unproven = undefined) => {
	recordAcceptance(`${w.dir}/${S1}`, at, w.dir, { unproven });
	review(w.dir, "r", { branch: "feat/s1", commit: at });
	return w;
};

const slicesLine = (dir) =>
	odin(dir, ["status"]).envelope.data.lines.find((l) =>
		l.startsWith("slices:"),
	);
const cardOf = (dir) =>
	odin(dir, [
		"evidence",
		...["--base", "main", "--head", "HEAD", "--feature", "alpha"],
	]).envelope.data.markdown;

/** What `odin next` says of the slice; the step and its question stay as without a gap. */
const nextSays = (dir) => {
	const { envelope, exitCode } = next(dir);
	expect(exitCode).toBe(0);
	expect(envelope.data.state).toBe("validate-owed");
	expect(envelope.data.decision_notes).toEqual([]);
	return envelope.diagnostics.filter((line) => line.startsWith("accepted: "));
};

/** Status and next say `text` of the slice, the card only `card`. */
const says = ({ dir }, text, card) => {
	expect(slicesLine(dir)).toContain(` ${text}`);
	expect(nextSays(dir)).toEqual([`accepted: s1 ${text}`]);
	expect(cardOf(dir)).toContain(`\naccepted: s1 ${card}\n`);
};

const saysNothing = ({ dir }) => {
	expect(slicesLine(dir)).toMatch(/accepted @ [0-9a-f]{7}$/);
	expect(nextSays(dir)).toEqual([]);
	expect(cardOf(dir)).not.toContain("\naccepted: ");
};

/** The gate of `odin accept` misses `count` proofs, and all three say as many. */
const agrees = (w, count) => {
	const { data } = odin(w.dir, [
		...["accept", "--check", S1, "--commit", w.Y],
	]).envelope;
	expect(data.owed ?? []).toHaveLength(count);
	if (count === 0) {
		saysNothing(w);
		return;
	}
	const proofs = `${count} proof${count === 1 ? "" : "s"}`;
	expect(slicesLine(w.dir)).toContain(` with ${proofs} not on record: `);
	expect(nextSays(w.dir)).toEqual([
		expect.stringContaining(` with ${proofs} not on record: `),
	]);
	expect(cardOf(w.dir)).toContain(`\naccepted: s1 without ${proofs}: `);
};

describe("an acceptance record that names the gap", () => {
	const WHY =
		"ask @someone at db.internal.example <!-- hidden --> about sk-0123";

	it(
		"is told with its reason, but for the public card, which has the proofs alone",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
			redAt(w.dir, w.Y, "B1", { base: w.X });
			accepted(w, w.Y, { proofs: ["parse-v1 B2 (red)"], reason: WHY });
			says(
				w,
				`without proof of parse-v1 B2 (red): ${WHY} (1 proof)`,
				"without 1 proof: `parse-v1 B2 (red)`",
			);
			const card = cardOf(w.dir);
			for (const part of ["@someone", "internal", "hidden", "sk-0123"])
				expect(card).not.toContain(part);
		},
		TIMEOUT,
	);
});

describe("an acceptance record that names none", () => {
	it(
		"a test never seen failing and one that no run names are told by the proof record",
		() => {
			const w = world(temp());
			const on = { base: w.X };
			preflightAt(w.dir, w.Y, "acceptable", on);
			redAt(w.dir, w.Y, "B1", { ...on, bucket: "passed" });
			accepted(w);
			const c7 = short(w.Y);
			says(
				w,
				`with 2 proofs not on record: parse-v1 B1: red not-red (passed) at ${c7}; parse-v1 B2: no red at ${c7} (no run on record names it under this name)`,
				"without 2 proofs: `parse-v1 B1 (red)`, `parse-v1 B2 (red)`",
			);
		},
		TIMEOUT,
	);

	it(
		"nothing is said when no line of the proof record is of its contract",
		() => {
			saysNothing(accepted(world(temp())));
		},
		TIMEOUT,
	);

	it(
		"what its runs leave to judge is not asked again",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, {
				base: w.X,
				support_notes: ["src/helper.mjs was written over the base."],
			});
			saysNothing(accepted(w));
		},
		TIMEOUT,
	);

	it(
		"the proof record is read once, whatever the number of slices",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, { base: w.X });
			accepted(w);
			approved(
				w.dir,
				S2,
				sliceText({ contracts: ["s2-v1"] }).replace("src/a.mjs", "src/b.mjs"),
				["s2-v1"],
			);
			const Y2 = commit(w.dir, "src/b.mjs", "b\n", "s2");
			preflightAt(w.dir, Y2, "acceptable", { base: w.Y, slice: "s2-v1" });
			recordAcceptance(`${w.dir}/${S2}`, Y2, w.dir);
			readShards.mockClear();
			expect(slicesLine(w.dir)).toMatch(/02-s2 .* with 2 proofs not on record/);
			expect(readShards).toHaveBeenCalledTimes(1);
		},
		TIMEOUT,
	);
});

describe("the gate judges a slice once", () => {
	/** How often the gate planned the proofs of a slice while `act` ran. */
	const plansIn = (act) => {
		runPreflight.mockClear();
		act();
		return runPreflight.mock.calls.length;
	};
	const cacheOf = (dir) => join(commonDirOf(dir), "odin", "accepted-gaps");
	/** The record of `odin accept` for s1 at `at`, on the developer's yes to the question that
	    it prints; before that it is refused and leaves neither a record nor an answer. */
	const acceptedOnYes = (w, at) => {
		const call = () => odin(w.dir, ["accept", S1, "--commit", at]).envelope;
		const before = [recordsIn(w.dir), existsSync(cacheOf(w.dir))];
		const { data, next: way } = call();
		expect(data.decision).toBe("refused");
		expect(data.question.question).toContain(`commit ${short(at)}`);
		expect(way).toBe(`none (the developer answers: ${data.question.question})`);
		expect([recordsIn(w.dir), existsSync(cacheOf(w.dir))]).toEqual(before);
		answerTo(w.dir, data.question, "1. Accept");
		const done = call().data;
		expect(done.decision).toBe("recorded");
		return JSON.parse(readFileSync(done.record, "utf-8"));
	};
	/** s1 accepted by a record from before the gate, B2 without a run. */
	const old = () => {
		const w = world(temp());
		preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
		redAt(w.dir, w.Y, "B1", { base: w.X });
		return accepted(w);
	};
	const GAP = / with 1 proof not on record: parse-v1 B2: no red /;

	it(
		"when it let the acceptance through, the record says so and it is not asked again",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, { base: w.X });
			expect(acceptedOnYes(w, w.Y).proofs_checked).toBe(true);
			review(w.dir, "r", { branch: "feat/s1", commit: w.Y });
			expect(
				plansIn(() => {
					expect(slicesLine(w.dir)).toMatch(/accepted @ [0-9a-f]{7}$/);
					expect(nextSays(w.dir)).toEqual([]);
				}),
			).toBe(0);
			expect(existsSync(cacheOf(w.dir))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"of an older record its answer is kept, until a proof of that slice comes",
		() => {
			const w = old();
			const says = () => expect(slicesLine(w.dir)).toMatch(GAP);
			expect(plansIn(says)).toBeGreaterThan(0);
			expect(plansIn(says)).toBe(0);
			expect(plansIn(() => expect(nextSays(w.dir)).toHaveLength(1))).toBe(0);
			redAt(w.dir, w.Y, "B2", { base: w.X, slice: "other-v1" });
			expect(plansIn(says)).toBe(0);
			redAt(w.dir, w.Y, "B2", { base: w.X });
			const isQuiet = () => saysNothing(w);
			expect(plansIn(isQuiet)).toBeGreaterThan(0);
			expect(plansIn(isQuiet)).toBe(0);
		},
		TIMEOUT,
	);

	/** s2 beside `w`'s s1, built on its own file; returns its commit. */
	const withS2 = (w) => {
		approved(
			w.dir,
			S2,
			sliceText({ contracts: ["s2-v1"] }).replace("src/a.mjs", "src/b.mjs"),
			["s2-v1"],
		);
		return commit(
			w.dir,
			"tests/b.test.mjs",
			'it("B1: adds", () => {});\nit("B2: subtracts", () => {});\n',
			"s2",
		);
	};
	const inS2 = (behaviour, title) => ({
		slice: "s2-v1",
		test: `tests/b.test.mjs::${behaviour}: ${title}`,
	});

	it(
		"a proof that comes while it judges is seen by the next call",
		() => {
			const w = old();
			const Y2 = withS2(w);
			const on = { base: w.Y, slice: "s2-v1" };
			preflightAt(w.dir, Y2, "acceptable", on);
			redAt(w.dir, Y2, "B1", { ...on, ...inS2("B1", "adds") });
			recordAcceptance(`${w.dir}/${S2}`, Y2, w.dir);
			const plan = runPreflight.getMockImplementation();
			runPreflight.mockImplementationOnce((options) => {
				redAt(w.dir, Y2, "B2", { ...on, ...inS2("B2", "subtracts") });
				return plan(options);
			});
			expect(slicesLine(w.dir)).toMatch(/02-s2 .* with 1 proof not on record/);
			expect(slicesLine(w.dir)).toMatch(/02-s2 [^·]*accepted @ [0-9a-f]{7}$/);
		},
		TIMEOUT,
	);

	it(
		"a later preflight of another slice at the same commit closes the gap",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, { base: w.X });
			const Y2 = withS2(w);
			accepted(w, Y2);
			recordAcceptance(`${w.dir}/${S2}`, Y2, w.dir);
			expect(slicesLine(w.dir)).toMatch(/01-s1 [^·]* not on record/);
			preflightAt(w.dir, Y2, "acceptable", { base: w.Y, slice: "s2-v1" });
			expect(slicesLine(w.dir)).toMatch(/01-s1 [^·]*accepted @ [0-9a-f]{7} ·/);
		},
		TIMEOUT,
	);

	it(
		"a gap stays told after a fix round, of which alone the proofs were checked",
		() => {
			const w = old();
			const path = ".odin/artifacts/reviews/r.md";
			appendFileSync(
				w.s1,
				`- 2026-11-25: fix1 agreed.\n\n#### Test Contract: fix1\n\nReview: \`${path}\`\n\n- **Behavior F1**: It rejects.\n`,
			);
			const F = commit(
				w.dir,
				"tests/f.test.mjs",
				'it("F1: rejects", () => {});\n',
				"fix",
				`Review: ${path}`,
			);
			const on = { base: w.Y, slice: "fix1" };
			preflightAt(w.dir, F, "acceptable", on);
			redAt(w.dir, F, "F1", { ...on, test: "tests/f.test.mjs::F1: rejects" });
			// The one way on is the developer's yes: not the old gap, nor its proof.
			const { data, next: way } = next(w.dir).envelope;
			expect(data.state).toBe("accept-again");
			expect(way).toMatch(
				/^none \(the developer accepts s1 again: .*; ask with odin accept --check, /,
			);
			expect(way).not.toMatch(/reprove-red|--unproven|\/odin:/);
			expect(acceptedOnYes(w, F)).not.toHaveProperty("proofs_checked");
			expect(slicesLine(w.dir)).toMatch(GAP);
		},
		TIMEOUT,
	);

	it(
		"a waived gap is asked in one question, whose yes records it as checked",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
			redAt(w.dir, w.Y, "B1", { base: w.X });
			const call = (...more) =>
				odin(w.dir, ["accept", S1, "--commit", w.Y, ...more]).envelope;
			// While a proof is missing there is no plain question that would pass it over.
			expect(call().data).toMatchObject({
				decision: "refused",
				question: null,
			});
			const waiver = ["--unproven", "no database here"];
			const { data, next: way } = call(...waiver);
			expect(data.question.header).toBe("No proof");
			expect(way).toBe(
				`none (the developer answers: ${data.question.question})`,
			);
			expect(recordsIn(w.dir)).toEqual([]);
			answer(w.dir, data.question.question, "Accept without proof");
			expect(call("--check", ...waiver).data.question).toBeNull();
			const done = call(...waiver).data;
			expect(done.decision).toBe("recorded");
			expect(JSON.parse(readFileSync(done.record, "utf-8"))).toMatchObject({
				unproven: { proofs: ["parse-v1 B2 (red)"] },
				proofs_checked: true,
			});
			expect(existsSync(cacheOf(w.dir))).toBe(false);
		},
		TIMEOUT,
	);

	it(
		"an answer that cannot be read or kept is no error: it judges again",
		() => {
			const w = old();
			const says = () => expect(slicesLine(w.dir)).toMatch(GAP);
			says();
			for (const name of readdirSync(cacheOf(w.dir)))
				writeFileSync(join(cacheOf(w.dir), name), "{torn");
			expect(plansIn(says)).toBeGreaterThan(0);
			expect(plansIn(says)).toBe(0);
			rmSync(cacheOf(w.dir), { recursive: true });
			writeFileSync(cacheOf(w.dir), "a file where the folder goes");
			expect(plansIn(says)).toBeGreaterThan(0);
			expect(odin(w.dir, ["status"]).envelope.diagnostics.join()).not.toContain(
				"cannot tell which",
			);
		},
		TIMEOUT,
	);
});

describe("status, next and the card judge as the gate of odin accept", () => {
	const PY = "tests/test_a.py";
	const method = (cls, name) =>
		`class ${cls}:\n    def ${name}(self):\n        assert True\n\n\n`;
	/** s1 with the contract lines `written`, its tests in `source`, preflight passed; `ran`
	    are the ids of the proven reds, in PY. */
	const python = (written, source, ran) => {
		const w = writtenWorld(temp(), written);
		w.Y = commit(w.dir, PY, source, "s1");
		preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
		for (const id of ran)
			redAt(w.dir, w.Y, "unmapped", { base: w.X, test: `${PY}::${id}` });
		return accepted(w);
	};
	const BARE = [["Test: `test_adds` in `tests/test_a.py`"]];
	const TWO = [
		[
			"Test: `test_adds` in `tests/test_a.py`",
			"Test: `test_more` in `tests/test_a.py`",
		],
	];
	const ONE = method("TestSum", "test_adds");
	const BOTH = `${ONE}def test_more():\n    assert True\n`;

	it.each([
		{
			form: "a method named without its class",
			of: [BARE, ONE, ["TestSum::test_adds"]],
			count: 0,
		},
		{
			form: "a method named with its class",
			of: [
				[["Test: `TestSum::test_adds` in `tests/test_a.py`"]],
				ONE,
				["TestSum::test_adds"],
			],
			count: 0,
		},
		{
			form: "a file written another way than in its red",
			of: [
				[["Test: `test_adds` in `./tests/test_a.py`"]],
				"def test_adds():\n    assert True\n",
				["test_adds"],
			],
			count: 1,
		},
		{
			form: "two tests of one behaviour, both proven",
			of: [TWO, BOTH, ["TestSum::test_adds", "test_more"]],
			count: 0,
		},
		{
			form: "two tests, one proven",
			of: [TWO, BOTH, ["TestSum::test_adds"]],
			count: 1,
		},
		{
			form: "a test renamed since its red",
			of: [BARE, ONE, ["TestSum::test_old"]],
			count: 1,
		},
		{
			form: "two classes with a method of the name, one proven",
			of: [BARE, ONE + method("TestList", "test_adds"), ["TestSum::test_adds"]],
			count: 1,
		},
	])(
		"$form",
		({ of, count }) => {
			agrees(python(...of), count);
		},
		TIMEOUT,
	);

	it(
		"two titles that begin with the behaviour, one proven",
		() => {
			const w = world(temp());
			w.Y = commit(
				w.dir,
				"tests/a.test.mjs",
				'it("B1: adds", () => {});\nit("B1: adds negatives", () => {});\nit("B2: subtracts", () => {});\n',
				"s1",
			);
			passedAt(w.dir, w.Y, { base: w.X });
			agrees(accepted(w), 1);
		},
		TIMEOUT,
	);

	it(
		"titles that name the behaviour, proven",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, { base: w.X });
			agrees(accepted(w), 0);
		},
		TIMEOUT,
	);

	it(
		"a commit that nothing judged",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, { base: w.X });
			w.Y = commit(w.dir, "src/a.mjs", "a\n", "more");
			// The preflight there, and both proofs.
			agrees(accepted(w), 3);
		},
		TIMEOUT,
	);
});
