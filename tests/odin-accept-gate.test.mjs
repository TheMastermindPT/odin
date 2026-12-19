// tests/odin-accept-gate.test.mjs: `odin accept` records an acceptance only when the proof
// record shows, for that slice at that commit, a passing preflight and every red and pin
// it lists proven (src/accept-gate.ts). `--check` says the same before the question and
// writes nothing; `--unproven` is the developer's own yes to a named gap. Covered: the
// commit amended after its proof, a fast lane's combined commit, a fix round, a behaviour
// with tests in two files, a test no behaviour id titles, a whole test file, a record
// made in another worktree or torn, and an acceptance recorded before this check. Real
// repositories, in-process.

import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { acceptCommand } from "../src/accept.ts";
import { envelopeSchema } from "../src/contract.ts";
import { validate } from "./helpers/json-schema.ts";
import {
	approved,
	commit,
	next,
	odin,
	passedAt,
	perform,
	preflightAt,
	redAt,
	S1,
	S2,
	short,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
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
const { temp, clean } = temps("odin-accept-gate-");
afterEach(clean);

const EVIDENCE = ".odin/evidence/features/alpha/slices/01-s1";

const accept = (cwd, ...args) => {
	const out = odin(cwd, ["accept", ...args]);
	expect(validate(out.envelope, envelopeSchema(acceptCommand))).toEqual([]);
	return out;
};

const recordsIn = (dir) =>
	readdirSync(join(dir, EVIDENCE)).filter((n) => n.startsWith("accepted-"));

/** What the refusal names: one `<what>` and its `<run>` per missing proof. */
const owedOf = ({ envelope }) => envelope.data.owed;

/** The base every fixture line is judged on: main. */
const on = (w) => ({ base: w.X });

/** The latest human answer of the worktree: `answer` to `question`. */
const answer = (dir, question, picked) =>
	put(
		gitDirOf(dir),
		"odin/last-answer.json",
		JSON.stringify({
			at: new Date().toISOString(),
			session_id: "session",
			worktree: dir,
			questions: [
				{
					header: "Checkpoint",
					question_sha256: createHash("sha256").update(question).digest("hex"),
					answer: picked,
				},
			],
		}),
	);

describe("odin accept without its proofs", () => {
	it.each([
		["with --commit", (w) => [S1, "--commit", w.Y]],
		["worked out from the branch", () => []],
	])(
		"%s is refused, naming the preflight to run, and records nothing",
		(_title, args) => {
			const w = world(temp());
			const out = accept(w.dir, ...args(w));
			expect(out.exitCode).toBe(1);
			expect(out.envelope.data.decision).toBe("refused");
			const run = `odin preflight --slice-file ${S1} --candidate ${w.Y}`;
			expect(owedOf(out)).toEqual([
				{
					what: `parse-v1: the candidate ${short(w.Y)} has no preflight yet`,
					run,
				},
			]);
			expect(out.envelope.next).toBe(run);
			expect(recordsIn(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"names every missing red with its own call, not only the first",
		() => {
			const w = world(temp());
			withRunner(w.dir);
			preflightAt(w.dir, w.Y, "uncertain", on(w));
			const out = accept(w.dir, S1, "--commit", w.Y);
			expect(out.exitCode).toBe(1);
			expect(owedOf(out).map((o) => o.what)).toEqual([
				`parse-v1 B1: no red at ${short(w.Y)}`,
				`parse-v1 B2: no red at ${short(w.Y)}`,
			]);
			for (const [i, title] of ["B1: adds", "B2: subtracts"].entries())
				expect(owedOf(out)[i].run).toMatch(
					new RegExp(`^odin reprove-red --slice-file .*::${title}' .* -- `),
				);
			expect(out.envelope.diagnostics.join("\n")).toContain(owedOf(out)[1].run);
		},
		TIMEOUT,
	);

	it(
		"each named call, run as printed, leads to ready and then to the record",
		() => {
			const w = world(temp());
			withRunner(w.dir);
			const Y2 = commit(w.dir, "src/a.mjs", "export const a = 1;\n", "impl");
			const ran = [];
			for (let i = 0; i < 6; i++) {
				const out = accept(w.dir, "--check", S1, "--commit", Y2);
				if (out.exitCode === 0) break;
				ran.push(owedOf(out).length);
				perform(w.dir, out.envelope.next);
			}
			expect(ran).toEqual([1, 2, 1]);
			const ready = accept(w.dir, "--check", S1, "--commit", Y2);
			expect(ready.envelope.data).toMatchObject({
				decision: "ready",
				commit: Y2,
			});
			expect(recordsIn(w.dir)).toEqual([]);
			expect(accept(w.dir).envelope.data).toMatchObject({
				decision: "recorded",
				commit: Y2,
			});
		},
		TIMEOUT,
	);

	it(
		"a preflight with findings and a red that passed are no proof",
		() => {
			const w = world(temp());
			preflightAt(w.dir, w.Y, "changes-required", on(w));
			const findings = accept(w.dir, S1, "--commit", w.Y);
			expect(owedOf(findings)[0].what).toContain("found what to fix");
			passedAt(w.dir, w.Y, on(w));
			redAt(w.dir, w.Y, "B1", { ...on(w), kind: "red", bucket: "passed" });
			const passed = accept(w.dir, S1, "--commit", w.Y);
			expect(passed.exitCode).toBe(1);
			expect(owedOf(passed).map((o) => o.what)).toEqual([
				`parse-v1 B1: red not-red (passed) at ${short(w.Y)}`,
			]);
		},
		TIMEOUT,
	);

	it(
		"a slice amended after its proofs owes them again at the new commit",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, on(w));
			git(w.dir, "commit", "-q", "--amend", "--allow-empty", "-m", "amended");
			const out = accept(w.dir, S1, "--commit", "HEAD");
			expect(out.exitCode).toBe(1);
			expect(owedOf(out)).toHaveLength(1);
			expect(owedOf(out)[0].run).toContain(git(w.dir, "rev-parse", "HEAD"));
		},
		TIMEOUT,
	);
});

describe("what counts as the proof of a test", () => {
	/** s1 whose contract text is `body`, its tests in `files`. */
	const contractWorld = (body, files) => {
		const w = world(temp(), { build: false });
		approved(
			w.dir,
			S1,
			sliceText().replace(
				/(### Test Contract: parse-v1\n\n)[\s\S]*?(?=\n## Write set)/,
				`$1${body}`,
			),
			["parse-v1"],
		);
		for (const [path, text] of Object.entries(files)) put(w.dir, path, text);
		const Y = commit(w.dir, "src/a.mjs", "a\n", "s1");
		preflightAt(w.dir, Y, "acceptable", on(w));
		return { ...w, Y };
	};
	const run = (w, test, behaviour) =>
		redAt(w.dir, w.Y, behaviour, { ...on(w), test });

	it(
		"a behaviour with tests in two files needs both runs, in odin next too",
		() => {
			const w = contractWorld(
				"- **Behavior B1**: It works.\n  - Test: `B1: x` -> `tests/a.test.mjs`; `B1: x` -> `tests/b.test.mjs`\n",
				{
					"tests/a.test.mjs": 'it("B1: x", () => {});\n',
					"tests/b.test.mjs": 'it("B1: x", () => {});\n',
				},
			);
			run(w, "tests/b.test.mjs::B1: x", "B1");
			const out = accept(w.dir, S1, "--commit", w.Y);
			expect(owedOf(out).map((o) => o.what)).toEqual([
				`parse-v1 B1 (tests/a.test.mjs::B1: x): no red at ${short(w.Y)}`,
			]);
			expect(next(w.dir).envelope.data.state).toBe("red-owed");
			run(w, "tests/a.test.mjs::B1: x", "B1");
			expect(accept(w.dir, S1, "--commit", w.Y).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a test its behaviour's id does not title counts by the contract's Test line",
		() => {
			const w = contractWorld(
				"- **Behavior B1**: It works.\n  - Test: `adds` -> `tests/a.test.mjs`\n",
				{ "tests/a.test.mjs": 'it("adds", () => {});\n' },
			);
			expect(owedOf(accept(w.dir, S1, "--commit", w.Y))).toHaveLength(1);
			run(w, "tests/a.test.mjs::adds", "unmapped");
			expect(accept(w.dir, S1, "--commit", w.Y).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a whole test file counts by the run that named no test",
		() => {
			const w = contractWorld(
				"- **Behavior B1**: It works.\n  - Test: `tests/a.test.mjs`\n",
				{ "tests/a.test.mjs": 'it("adds", () => {});\n' },
			);
			expect(owedOf(accept(w.dir, S1, "--commit", w.Y))).toHaveLength(1);
			redAt(w.dir, w.Y, "B1", { ...on(w), tests: [], outcome: "red" });
			expect(accept(w.dir, S1, "--commit", w.Y).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a refactor pin owes a pin: a red of the same test is none",
		() => {
			const w = contractWorld(
				"- **Behavior B1**: It works.\n  - Test: `B1: x` -> `tests/a.test.mjs`\n  - Expected red: none — refactor pin\n",
				{ "tests/a.test.mjs": 'it("B1: x", () => {});\n' },
			);
			run(w, "tests/a.test.mjs::B1: x", "B1");
			const out = accept(w.dir, S1, "--commit", w.Y);
			expect(owedOf(out)[0].what).toBe(`parse-v1 B1: no pin at ${short(w.Y)}`);
			expect(owedOf(out)[0].run).toContain("--expect green");
			redAt(w.dir, w.Y, "B1", {
				...on(w),
				kind: "pin",
				test: "tests/a.test.mjs::B1: x",
				bucket: "passed",
			});
			expect(accept(w.dir, S1, "--commit", w.Y).exitCode).toBe(0);
		},
		TIMEOUT,
	);
});

describe("a commit past the slice's own", () => {
	/** s1 proven at Y, s2 committed on it at Z (proven when `proven`). */
	const stacked = ({ proven = true } = {}) => {
		const w = world(temp());
		passedAt(w.dir, w.Y, on(w));
		approved(w.dir, S2, sliceText({ contracts: ["s2-v1"], ids: ["C1"] }), [
			"s2-v1",
		]);
		const Z = commit(
			w.dir,
			"tests/c.test.mjs",
			'it("C1: adds", () => {});\n',
			"s2",
		);
		if (proven) {
			const fields = { base: w.Y, slice: "s2-v1" };
			preflightAt(w.dir, Z, "acceptable", fields);
			redAt(w.dir, Z, "C1", { ...fields, test: "tests/c.test.mjs::C1: adds" });
		}
		return { ...w, Z };
	};

	it(
		"fast: both slices are accepted at the combined commit by their own proofs",
		() => {
			const w = stacked();
			for (const file of [S1, S2])
				expect(
					accept(w.dir, file, "--commit", w.Z).envelope.data,
				).toMatchObject({ decision: "recorded", commit: w.Z });
		},
		TIMEOUT,
	);

	it(
		"a combined commit that nobody judged is refused for each slice",
		() => {
			const w = stacked({ proven: false });
			for (const file of [S1, S2])
				expect(accept(w.dir, file, "--commit", w.Z).exitCode).toBe(1);
		},
		TIMEOUT,
	);

	it(
		"a slice accepted again after a fix round owes the fix contract's proofs",
		() => {
			const review = ".odin/artifacts/reviews/r.md";
			const w = world(temp());
			passedAt(w.dir, w.Y, on(w));
			appendFileSync(
				w.s1,
				`- 2026-11-25: fix1 agreed.\n\n#### Test Contract: fix1\n\nReview: \`${review}\`\n\n- **Behavior F1**: It rejects.\n`,
			);
			const F = commit(
				w.dir,
				"tests/f.test.mjs",
				'it("F1: rejects", () => {});\n',
				"fix",
				`Review: ${review}`,
			);
			const out = accept(w.dir, S1, "--commit", F);
			expect(owedOf(out).map((o) => o.run)).toEqual([
				`odin preflight --slice-file ${S1} --slice fix1 --candidate ${F}`,
			]);
			const fields = { base: w.Y, slice: "fix1" };
			preflightAt(w.dir, F, "acceptable", fields);
			expect(owedOf(accept(w.dir, S1, "--commit", F))[0].what).toBe(
				`fix1 F1: no red at ${short(F)}`,
			);
			redAt(w.dir, F, "F1", {
				...fields,
				test: "tests/f.test.mjs::F1: rejects",
			});
			expect(accept(w.dir, S1, "--commit", F).exitCode).toBe(0);
		},
		TIMEOUT,
	);
});

describe("the record itself", () => {
	it(
		"a torn line is cannot tell, exit 2, never a pass",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, on(w));
			appendFileSync(
				join(commonDirOf(w.dir), "odin", "proof", "t.jsonl"),
				'\n{"schema": 1, "odi',
			);
			const { exitCode, envelope } = accept(w.dir, S1, "--commit", w.Y);
			expect(exitCode).toBe(2);
			expect(envelope.summary).toMatch(/^cannot tell the proof: /);
			expect(envelope.next).toMatch(/^none \(a person repairs the proof shard/);
			expect(recordsIn(w.dir)).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a slice proven in a linked worktree is accepted from the main checkout",
		() => {
			const w = world(temp());
			withRunner(w.dir);
			git(w.dir, "switch", "-q", "main");
			const linked = `${w.dir}-wt`;
			git(w.dir, "worktree", "add", "-q", linked, "feat/s1");
			const ran = odin(linked, [
				"preflight",
				"--slice-file",
				w.s1,
				"--base",
				w.X,
				"--candidate",
				w.Y,
			]);
			expect(ran.exitCode).toBe(0);
			for (const b of ["B1", "B2"]) redAt(linked, w.Y, b, on(w));
			expect(accept(w.dir, w.s1, "--commit", w.Y).exitCode).toBe(0);
		},
		TIMEOUT,
	);
});

describe("accepting without a proof, knowingly", () => {
	const WHY = "the test database is not installed";
	const owing = () => {
		const w = world(temp());
		preflightAt(w.dir, w.Y, "acceptable", on(w));
		redAt(w.dir, w.Y, "B1", on(w));
		return w;
	};
	const call = (w) => [S1, "--commit", w.Y, "--unproven", WHY];

	it(
		"prints the question to ask, and records only on its own answer",
		() => {
			const w = owing();
			const asked = accept(w.dir, ...call(w));
			expect(asked.exitCode).toBe(1);
			const { question } = asked.envelope.data;
			expect(question.question).toBe(
				`Slice 01-s1: no program has seen the proof of parse-v1 B2 (red). It cannot be made here: ${WHY}. Accept the slice without it?`,
			);
			expect(asked.envelope.next).toMatch(/^none \(/);
			// The ordinary checkpoint's yes, and a no to the real question, are no waiver.
			answer(w.dir, "Accept this slice?", "Accept without proof");
			expect(accept(w.dir, ...call(w)).exitCode).toBe(1);
			answer(w.dir, question.question, "Do not accept");
			expect(accept(w.dir, ...call(w)).exitCode).toBe(1);
			expect(recordsIn(w.dir)).toEqual([]);

			answer(w.dir, question.question, question.options[0].label);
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

	it(
		"a proof that ran and failed, and a preflight, cannot be waived",
		() => {
			const w = owing();
			redAt(w.dir, w.Y, "B2", { ...on(w), bucket: "passed" });
			const failed = accept(w.dir, ...call(w));
			expect(failed.exitCode).toBe(1);
			expect(failed.envelope.data.question).toBeNull();
			const bare = world(temp());
			expect(accept(bare.dir, ...call(bare)).envelope.data.question).toBeNull();
		},
		TIMEOUT,
	);

	it(
		"with nothing missing, no reason, or beside --evidence the flag is a broken call",
		() => {
			const w = owing();
			expect(accept(w.dir, ...call(w), "--evidence", `${S1}:1`).exitCode).toBe(
				2,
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

describe("an acceptance recorded before this check", () => {
	it(
		"stays accepted in status, and odin next goes on past it",
		() => {
			const w = world(temp());
			recordAcceptance(w.s1, w.Y, w.dir);
			const { data } = status(w.dir).envelope;
			expect(data.features[0].slices[0].acceptance).toEqual({
				state: "accepted",
				commit: w.Y,
				reason: null,
			});
			expect(next(w.dir).envelope.data.state).toBe("more-or-finish");
		},
		TIMEOUT,
	);
});
