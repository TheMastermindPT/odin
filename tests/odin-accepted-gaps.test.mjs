// tests/odin-accepted-gaps.test.mjs: the proofs an accepted slice stands without are said by
// `odin status`, by `odin next` once the slices are done and by the Evidence Card
// (src/accepted-gaps.ts): how many and which, as the acceptance records say. It is told,
// never asked and never judged again, and the public card holds no written text.

import { appendFileSync, readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { answer, recordsIn } from "./helpers/accept-fixtures.mjs";
import {
	approved,
	commit,
	FEATURE,
	next,
	odin,
	passedAt,
	preflightAt,
	redAt,
	review,
	S1,
	short,
	sliceText,
	world,
} from "./helpers/next-fixtures.mjs";
import { answerTo, recordAcceptance } from "./helpers/said-yes.mjs";
import { temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const seen = vi.hoisted(() => ({ git: 0, isOff: false }));

vi.mock("node:child_process", async (original) => {
	const real = await original();
	const counted =
		(run) =>
		(command, ...rest) => {
			if (command === "git") seen.git++;
			return run(command, ...rest);
		};
	return {
		...real,
		spawnSync: counted(real.spawnSync),
		execFileSync: counted(real.execFileSync),
	};
});
// Without the feature: as when no feature is current, and so nothing is looked up.
vi.mock("../src/accepted-gaps.ts", async (original) => {
	const real = await original();
	return {
		...real,
		acceptedGaps: (read, feature) =>
			real.acceptedGaps(read, seen.isOff ? null : feature),
	};
});

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-accepted-gaps-");
afterEach(() => {
	seen.isOff = false;
	clean();
});

const B1 = "parse-v1 B1 (red)";
const B2 = "parse-v1 B2 (red)";
const F1 = "fix1 F1 (red)";

/** Slice s1 accepted at its candidate once for each of `records` (the oldest first; what a
    record says beside the commit), its deep-review clear. */
const accepted = (w, ...records) => {
	for (const says of records)
		recordAcceptance(`${w.dir}/${S1}`, w.Y, w.dir, says);
	review(w.dir, "r", { branch: "feat/s1", commit: w.Y });
	return w;
};

const without = (reason, ...proofs) => ({ unproven: { proofs, reason } });

const slicesLine = (dir) =>
	odin(dir, ["status"]).envelope.data.lines.find((l) =>
		l.startsWith("slices:"),
	);
const cardOf = (dir) =>
	odin(dir, [
		"evidence",
		...["--base", "main", "--head", "HEAD", "--feature", "alpha"],
	]).envelope.data.markdown;

/** What `odin next` says of the slices; the step and its question stay as without a gap. */
const nextSays = (dir) => {
	const { envelope, exitCode } = next(dir);
	expect(exitCode).toBe(0);
	expect(envelope.data.state).toBe("validate-owed");
	expect(envelope.data.decision_notes).toEqual([]);
	return envelope.diagnostics.filter((line) => line.startsWith("accepted: "));
};

/** Status and next say `text` of the slice, the card only `card`. */
const says = ({ dir }, text, card) => {
	expect(slicesLine(dir)).toMatch(/accepted @ [0-9a-f]{7} without /);
	expect(slicesLine(dir).endsWith(` ${text}`)).toBe(true);
	expect(nextSays(dir)).toEqual([`accepted: s1 ${text}`]);
	expect(cardOf(dir)).toContain(`\naccepted: s1 ${card}\n`);
};

const saysNothing = ({ dir }) => {
	expect(slicesLine(dir)).toMatch(/accepted @ [0-9a-f]{7}$/);
	expect(nextSays(dir)).toEqual([]);
	expect(cardOf(dir)).not.toContain("\naccepted: ");
};

describe("what the acceptance records say is told", () => {
	const WHY =
		"ask @someone at db.internal.example <!-- hidden --> about sk-0123";

	it(
		"a gap with its reason, but for the public card, which has the proofs alone",
		() => {
			const w = accepted(world(temp()), without(WHY, B2));
			says(
				w,
				`without proof of ${B2}: ${WHY} (1 proof)`,
				`without 1 proof: \`${B2}\``,
			);
			const card = cardOf(w.dir);
			for (const part of ["@someone", "internal", "hidden", "sk-0123"])
				expect(card).not.toContain(part);
		},
		TIMEOUT,
	);

	it.each([
		{
			form: "a newer record that says nothing leaves the older gap told",
			records: [without("no database", B2), {}, {}],
			text: `without proof of ${B2}: no database (1 proof)`,
			card: `without 1 proof: \`${B2}\``,
		},
		{
			form: "the gap of a fix round stands beside the older one",
			records: [without("no database", B2), {}, without("no service", F1)],
			text: `without proof of ${B2}, ${F1}: no database; no service (2 proofs)`,
			card: `without 2 proofs: \`${B2}\`, \`${F1}\``,
		},
		{
			form: "a gap that a fix round took over into its record is told once",
			records: [
				without("no database", B2),
				without("no database; no service", B2, F1),
			],
			text: `without proof of ${B2}, ${F1}: no database; no service (2 proofs)`,
			card: `without 2 proofs: \`${B2}\`, \`${F1}\``,
		},
		{
			form: "of a slice whose proofs were checked again only the new gap counts",
			records: [
				without("no database", B1),
				{ ...without("no service", B2), checked: true },
				{},
			],
			text: `without proof of ${B2}: no service (1 proof)`,
			card: `without 1 proof: \`${B2}\``,
		},
	])(
		"$form",
		({ records, text, card }) => {
			says(accepted(world(temp()), ...records), text, card);
		},
		TIMEOUT,
	);
});

describe("nothing is told", () => {
	it(
		"of a slice whose records say nothing, whatever the proof record lacks",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
			redAt(w.dir, w.Y, "B1", { base: w.X, bucket: "passed" });
			saysNothing(accepted(w, {}));
		},
		TIMEOUT,
	);

	it(
		"of a gap from before the proofs were checked",
		() => {
			const records = [without("no database", B2), { checked: true }, {}];
			saysNothing(accepted(world(temp()), ...records));
		},
		TIMEOUT,
	);
});

describe("the record of odin accept", () => {
	/** The record of `odin accept` for s1 at `at`, on the developer's yes to the question that
	    it prints; before that it is refused and leaves no record. */
	const acceptedOnYes = (w, at) => {
		const call = () => odin(w.dir, ["accept", S1, "--commit", at]).envelope;
		const before = recordsIn(w.dir);
		const { data, next: way } = call();
		expect(data.decision).toBe("refused");
		expect(data.question.question).toContain(`commit ${short(at)}`);
		expect(way).toBe(`none (the developer answers: ${data.question.question})`);
		expect(recordsIn(w.dir)).toEqual(before);
		answerTo(w.dir, data.question, "1. Accept");
		const done = call().data;
		expect(done.decision).toBe("recorded");
		return JSON.parse(readFileSync(done.record, "utf-8"));
	};

	it(
		"says that the proofs of the slice were checked",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, { base: w.X });
			expect(acceptedOnYes(w, w.Y).proofs_checked).toBe(true);
			review(w.dir, "r", { branch: "feat/s1", commit: w.Y });
			saysNothing(w);
		},
		TIMEOUT,
	);

	it(
		"does not say so after a fix round, whose proofs alone were checked, and the older gap stays told",
		() => {
			const w = accepted(world(temp()), without("no database", B2), {});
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
			expect(slicesLine(w.dir)).toContain(
				`accepted @ ${short(F)} without proof of ${B2}: no database (1 proof)`,
			);
		},
		TIMEOUT,
	);

	it(
		"of a waived gap comes from one question, and says that the rest was checked",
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
				unproven: { proofs: [B2] },
				proofs_checked: true,
			});
		},
		TIMEOUT,
	);
});

describe("the cost", () => {
	/** The git processes that `act` starts, with the gaps told or without. */
	const gitIn = (act, isOff) => {
		seen.isOff = isOff;
		seen.git = 0;
		act();
		return seen.git;
	};

	it(
		"ten accepted slices take status and next no git process more than without it",
		() => {
			const w = accepted(world(temp()), without("no database", B2), {});
			for (let n = 2; n <= 10; n++) {
				const file = `${FEATURE}/slices/${String(n).padStart(2, "0")}-s${n}.md`;
				const text = sliceText({ contracts: [`s${n}-v1`] });
				const own = text.replace("src/a.mjs", `src/s${n}.mjs`);
				approved(w.dir, file, own, [`s${n}-v1`]);
				const base = w.Y;
				w.Y = commit(w.dir, `src/s${n}.mjs`, `${n}\n`, `s${n}`);
				preflightAt(w.dir, w.Y, "acceptable", { base, slice: `s${n}-v1` });
				recordAcceptance(`${w.dir}/${file}`, w.Y, w.dir);
			}
			review(w.dir, "r", { branch: "feat/s1", commit: w.Y });
			for (const act of [() => slicesLine(w.dir), () => nextSays(w.dir)]) {
				// The first call in a process also looks up what later ones keep: it is made
				// without the gaps, so that anything kept for them still counts below.
				gitIn(act, true);
				const bare = gitIn(act, true);
				expect(bare).toBeGreaterThan(0);
				expect(gitIn(act, false)).toBe(bare);
			}
			expect(slicesLine(w.dir).match(/accepted @ /g)).toHaveLength(10);
			expect(nextSays(w.dir)).toHaveLength(1);
		},
		TIMEOUT,
	);
});
