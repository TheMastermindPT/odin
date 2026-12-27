// tests/odin-accept-gate.test.mjs: `odin accept` records an acceptance only when the proof
// record shows, for that slice at that commit, a passing preflight and every red and pin
// it lists proven (src/accept-gate.ts). `--check` says the same before the question and
// writes nothing; `--unproven` is in odin-accept-waiver.test.mjs. Covered: the
// commit amended after its proof, a fast lane's combined commit, a fix round, a behaviour
// with tests in two files, a test no behaviour id titles, a whole test file, a record
// made in another worktree or torn, a contract changed after its proofs, a run of no
// planned test, the printed commands run as printed, and an acceptance recorded before
// this check. Real repositories, in-process.

import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { contractHash } from "../skills/_shared/test-contract.mjs";
import {
	acceptYes as accept,
	aTest,
	on,
	owedOf,
	recordsIn,
} from "./helpers/accept-fixtures.mjs";
import {
	approved,
	commit,
	next,
	odin,
	passedAt,
	perform,
	preflightAt,
	preflightOf,
	proofLine,
	redAt,
	review,
	S1,
	S2,
	short,
	sliceText,
	withRunner,
	world,
} from "./helpers/next-fixtures.mjs";
import { recordAcceptance } from "./helpers/said-yes.mjs";
import { commonDirOf, git, put, status, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(180_000);
const { temp, clean } = temps("odin-accept-gate-");
afterEach(clean);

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
			const run = preflightOf(w);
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
		"names every missing red, not only the first, with the one call that makes both",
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
			const [{ run: one }, two] = owedOf(out);
			expect(one).toMatch(
				/^odin reprove-red --slice-file .*::B1: adds' .*::B2: subtracts' .* -- /,
			);
			expect(two).toEqual({
				what: `parse-v1 B2: no red at ${short(w.Y)}`,
				settled_by: 0,
			});
			expect(out.envelope.next).toBe(one);
			expect(out.envelope.diagnostics.slice(0, 4)).toEqual([
				`owed: parse-v1 B1: no red at ${short(w.Y)}`,
				`run: ${one}`,
				`owed: parse-v1 B2: no red at ${short(w.Y)}`,
				"run: the call of parse-v1 B1 (red) settles it too",
			]);

			// A test that ran and failed keeps a call of its own beside one that never ran.
			redAt(w.dir, w.Y, "B1", { ...on(w), bucket: "passed" });
			const apart = owedOf(accept(w.dir, S1, "--commit", w.Y));
			expect(apart[0].run).toMatch(/^fix the test or the code/);
			expect(apart[0].run).not.toContain("B2: subtracts");
			expect(apart[1].run).toMatch(/^odin reprove-red .*B2: subtracts/);
			expect(apart[1].run).not.toContain("B1: adds");
		},
		TIMEOUT,
	);

	it(
		"prints each distinct call once for 40 owed tests, no longer than one call for each",
		() => {
			const w = world(temp());
			withRunner(w.dir);
			const ids = Array.from({ length: 40 }, (_, i) => `B${i + 1}`);
			approved(w.dir, S1, sliceText({ ids }), ["parse-v1"]);
			const Y = ["a", "b"]
				.map((name, half) =>
					commit(
						w.dir,
						`tests/${name}.test.mjs`,
						ids
							.slice(half * 30, half * 30 + 30)
							.map((id) => `it("${id}: it's kept", () => {});\n`)
							.join(""),
						name,
					),
				)
				.at(-1);
			preflightAt(w.dir, Y, "uncertain", on(w));
			const { envelope } = accept(w.dir, S1, "--commit", Y);
			const { owed } = envelope.data;
			expect(owed).toHaveLength(40);
			// The first test of each file carries the call; the others point at it.
			expect(owed.flatMap((o, i) => (o.run ? [i] : []))).toEqual([0, 30]);
			expect(owed.map((o) => o.settled_by ?? null)).toEqual(
				ids.map((_, i) => (i % 30 === 0 ? null : i < 30 ? 0 : 30)),
			);
			for (const [i, id] of ids.entries())
				expect(owed[owed[i].settled_by ?? i].run).toContain(`::${id}: `);

			// What 0.4.1 printed: the call of each test alone, in both lists.
			const alone = ids.map((id, i) => {
				const name = i < 30 ? "a" : "b";
				const { run } = owed[i < 30 ? 0 : 30];
				const at = run.indexOf(" --test ");
				const test = `tests/${name}.test.mjs::${id}: it'\\''s kept`;
				return `${run.slice(0, at)} --test '${test}'${run.slice(run.indexOf(" --link "))}`;
			});
			const before = {
				...envelope,
				next: alone[0],
				data: {
					...envelope.data,
					owed: owed.map(({ what }, i) => ({ what, run: alone[i] })),
				},
				diagnostics: [
					...owed.flatMap(({ what }, i) => [
						`owed: ${what}`,
						`run: ${alone[i]}`,
					]),
					`NEXT: ${alone[0]}`,
				],
			};
			expect(JSON.stringify(envelope).length).toBeLessThan(
				JSON.stringify(before).length,
			);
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
			// The preflight, then one call for both tests of the file.
			expect(ran).toEqual([1, 2]);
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
			const amended = git(w.dir, "rev-parse", "HEAD");
			expect(owedOf(out)[0].what).toContain(short(amended));
			expect(owedOf(out)[0].run).toBe(next(w.dir).envelope.next);
		},
		TIMEOUT,
	);

	it(
		"a planned proof that failed blocks although its row names no behaviour",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, on(w));
			proofLine(w.dir, {
				...on(w),
				commit: w.Y,
				tests: [aTest("tests/a.test.mjs::B1: adds", "unmapped", "passed")],
			});
			const out = accept(w.dir, S1, "--commit", w.Y);
			expect(out.exitCode).toBe(1);
			expect(owedOf(out)).toHaveLength(1);
			expect(owedOf(out)[0].what).toContain("not-red (passed)");
			expect(owedOf(out)[0].run).toMatch(/^fix the test or the code, commit/);
		},
		TIMEOUT,
	);

	it.each([
		["a mistyped title", "tests/a.test.mjs::B1 ads", "unmapped", "not-found"],
		["a proven helper test", "tests/h.test.mjs::helps", "unmapped", "failed"],
		["a helper named like B1", "tests/h.test.mjs::B1: x", "B1", "passed"],
	])(
		"%s beside the planned proofs is told and never blocks",
		(_title, id, behaviour, bucket) => {
			const w = world(temp());
			passedAt(w.dir, w.Y, on(w));
			proofLine(w.dir, {
				...on(w),
				commit: w.Y,
				tests: [aTest(id, behaviour, bucket)],
			});
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
			const out = accept(w.dir, S1, "--commit", w.Y);
			expect(out.exitCode).toBe(0);
			expect(out.envelope.diagnostics.join("\n")).toContain(
				`the red of ${id} (`,
			);
		},
		TIMEOUT,
	);

	it(
		"the commands printed in a subfolder run there",
		() => {
			const w = world(temp());
			withRunner(w.dir);
			const Y2 = commit(w.dir, "src/a.mjs", "export const a = 1;\n", "impl");
			const sub = join(w.dir, "src");
			const check = () => accept(sub, "--check", w.s1, "--commit", Y2);
			let out = check();
			for (let i = 0; out.exitCode !== 0 && i < 5; i++) {
				expect(perform(sub, out.envelope.next).exitCode).toBe(0);
				out = check();
			}
			expect(out.envelope.data.decision).toBe("ready");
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
		"a merge of the target between the two slices brings no unjudged commit of the other feature",
		() => {
			const w = world(temp());
			passedAt(w.dir, w.Y, on(w));
			approved(w.dir, S2, sliceText({ contracts: ["s2-v1"], ids: ["C1"] }), [
				"s2-v1",
			]);
			git(w.dir, "switch", "-q", "main");
			commit(w.dir, "src/other.mjs", "o\n", "another feature");
			git(w.dir, "switch", "-q", "feat/s1");
			git(w.dir, "merge", "-q", "--no-ff", "--no-edit", "main");
			const M = git(w.dir, "rev-parse", "HEAD");
			const Z = commit(
				w.dir,
				"tests/c.test.mjs",
				'it("C1: adds", () => {});\n',
				"s2",
			);
			const fields = { base: M, slice: "s2-v1" };
			preflightAt(w.dir, Z, "acceptable", fields);
			redAt(w.dir, Z, "C1", { ...fields, test: "tests/c.test.mjs::C1: adds" });
			expect(accept(w.dir, S1, "--commit", Z).envelope.data).toMatchObject({
				decision: "recorded",
				commit: Z,
			});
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
		"fast slice 2 before any acceptance: the printed preflight names its base and runs",
		() => {
			const w = stacked({ proven: false });
			const out = accept(w.dir, S2, "--commit", w.Z);
			expect(out.envelope.next).toBe(
				`odin preflight --slice-file ${S2} --slice s2-v1 --base ${w.Y} --candidate ${w.Z}`,
			);
			expect(perform(w.dir, out.envelope.next).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a base nothing tells is a part for the agent to fill in, never exit 2",
		() => {
			const w = world(temp());
			approved(w.dir, S2, sliceText({ contracts: ["s2-v1"], ids: ["C1"] }), [
				"s2-v1",
			]);
			const Z = commit(w.dir, "c.txt", "c\n", "s2");
			// A passing line that kept no base tells no plan, so it is no pass.
			preflightAt(w.dir, Z, "acceptable", { slice: "s2-v1", base: null });
			const out = accept(w.dir, S2, "--commit", Z);
			expect(out.exitCode).toBe(1);
			expect(out.envelope.next).toMatch(
				/^none \(agent work: odin preflight .*--base <the commit before /,
			);
		},
		TIMEOUT,
	);

	it(
		"a fix in the last slice's file that voids slice 1: odin next names the owed proofs first, each command runs",
		() => {
			const review = ".odin/artifacts/reviews/r.md";
			const w = stacked();
			for (const file of [S1, S2])
				expect(accept(w.dir, file, "--commit", w.Z).exitCode).toBe(0);
			appendFileSync(
				join(w.dir, S2),
				`- 2026-11-25: fix1 agreed.\n\n#### Test Contract: fix1\n\nReview: \`${review}\`\n\n- **Behavior F1**: It rejects.\n`,
			);
			put(w.dir, "src/a.mjs", "a\n");
			const F = commit(
				w.dir,
				"tests/f.test.mjs",
				'it("F1: rejects", () => {});\n',
				"fix",
				`Review: ${review}`,
			);
			const named = `odin preflight --slice-file ${S2} --slice fix1 --base ${w.Z} --candidate ${F}`;
			expect(accept(w.dir, S1, "--commit", F).envelope.next).toBe(named);
			const step = next(w.dir).envelope;
			expect(step.data).toMatchObject({ state: "preflight-owed", slice: "s1" });
			expect(step.next).toBe(named);
			expect(perform(w.dir, named).exitCode).toBe(0);
			expect(next(w.dir).envelope.data.state).toBe("red-owed");
			redAt(w.dir, F, "F1", {
				base: w.Z,
				slice: "fix1",
				test: "tests/f.test.mjs::F1: rejects",
			});
			expect(next(w.dir).envelope.data.state).toBe("accept-again");
			expect(accept(w.dir, S1, "--commit", F).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a fix that failed is corrected by a second commit of its round: judged once, from before the first",
		() => {
			const review = ".odin/artifacts/reviews/r.md";
			const w = world(temp());
			passedAt(w.dir, w.Y, on(w));
			appendFileSync(
				w.s1,
				`- 2026-11-25: fix1 agreed.\n\n#### Test Contract: fix1\n\nReview: \`${review}\`\n\n- **Behavior F1**: It rejects.\n`,
			);
			const fix = (text) =>
				commit(w.dir, "tests/f.test.mjs", text, "fix", `Review: ${review}`);
			const F = fix("broken\n");
			const at = { base: w.Y, slice: "fix1" };
			preflightAt(w.dir, F, "changes-required", at);
			redAt(w.dir, F, "F1", {
				...at,
				test: "tests/f.test.mjs::F1: rejects",
				bucket: "passed",
			});
			const F2 = fix('it("F1: rejects", () => {});\n');
			const named = `odin preflight --slice-file ${S1} --slice fix1 --base ${w.Y} --candidate ${F2}`;
			const out = accept(w.dir, S1, "--commit", F2);
			expect(owedOf(out).map((o) => o.run)).toEqual([named]);
			expect(perform(w.dir, named).exitCode).toBe(0);
			redAt(w.dir, F2, "F1", { ...at, test: "tests/f.test.mjs::F1: rejects" });
			expect(accept(w.dir, S1, "--commit", F2).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"fast: once slice 1 is accepted at the combined commit, slice 2 is ready to accept, not owed a build",
		() => {
			const w = stacked();
			expect(accept(w.dir, S1, "--commit", w.Z).exitCode).toBe(0);
			const { data } = next(w.dir).envelope;
			expect(data).toMatchObject({ state: "review-or-accept", slice: "s2" });
		},
		TIMEOUT,
	);

	// Two test files: B1 and B2 pass with src/a.mjs there, C1 with src/c.mjs.
	const TWO_FILES = `import { existsSync, writeFileSync } from "node:fs";
const out = process.argv.find((a) => a.startsWith("--outputFile="))?.slice(13);
const of = (file, source) => (name) => \`<testcase classname="\${file}" name="\${name}">\${existsSync(source) ? "" : '<failure message="none">t</failure>'}</testcase>\`;
const cases = [
	...["B1: adds", "B2: subtracts"].map(of("tests/a.test.mjs", "src/a.mjs")),
	...["C1: counts"].map(of("tests/c.test.mjs", "src/c.mjs")),
];
if (out) writeFileSync(out, \`<?xml version="1.0"?><testsuites><testsuite name="t">\${cases.join("")}</testsuite></testsuites>\`);
process.exit(existsSync("src/a.mjs") && existsSync("src/c.mjs") ? 0 : 1);
`;

	it(
		"fast: two slices that share a contract id get to accepted by the printed commands alone",
		() => {
			const w = world(temp(), {
				intent: { lane: "fast" },
				slice: { lane: "fast" },
			});
			withRunner(w.dir);
			put(w.dir, "node_modules/vitest/vitest.mjs", TWO_FILES);
			/** Runs what odin next prints while it is a command; the state it ends in. */
			const follow = () => {
				for (let i = 0; i < 8; i++) {
					const { next: line, data } = next(w.dir).envelope;
					if (!line.startsWith("odin ") || line.startsWith("odin packet"))
						return data.state;
					expect(perform(w.dir, line).exitCode, line).toBe(0);
				}
				return "no end";
			};
			commit(w.dir, "src/a.mjs", "export const a = 1;\n", "s1 code");
			expect(follow()).toBe("more-or-finish");
			approved(w.dir, S2, sliceText({ lane: "fast", ids: ["C1"] }), [
				"parse-v1",
			]);
			put(w.dir, "src/c.mjs", "export const c = 1;\n");
			const Z = commit(
				w.dir,
				"tests/c.test.mjs",
				'it("C1: counts", () => {});\n',
				"s2",
			);
			expect(follow()).toBe("more-or-finish");
			for (const file of [S1, S2])
				expect(accept(w.dir, file, "--commit", Z).envelope.data).toMatchObject({
					decision: "recorded",
					commit: Z,
				});
			const { features } = status(w.dir).envelope.data;
			expect(features[0].slices.map((s) => s.acceptance.state)).toEqual([
				"accepted",
				"accepted",
			]);
		},
		TIMEOUT,
	);

	it(
		"older proofs of a contract id two slices share are owed again: no line says whose they are",
		() => {
			const w = world(temp());
			approved(w.dir, S2, sliceText(), ["parse-v1"]);
			passedAt(w.dir, w.Y, on(w));
			const out = accept(w.dir, S2, "--commit", w.Y);
			expect(out.exitCode).toBe(1);
			expect(out.envelope.next).toContain(S2);
			expect(out.envelope.diagnostics.join("\n")).toContain(
				"two slices share the contract id parse-v1",
			);
			const contract = contractHash(
				readFileSync(join(w.dir, S2), "utf-8"),
				"parse-v1",
			);
			passedAt(w.dir, w.Y, { ...on(w), contract });
			expect(accept(w.dir, S2, "--commit", w.Y).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a fix commit that names no review cannot be accepted, nor waived",
		() => {
			const file = ".odin/artifacts/reviews/r.md";
			const w = world(temp());
			passedAt(w.dir, w.Y, on(w));
			review(w.dir, "r", {
				branch: "feat/s1",
				commit: w.Y,
				status: "blocked",
			});
			appendFileSync(
				w.s1,
				`- 2026-11-25: fix1 agreed.\n\n#### Test Contract: fix1\n\nReview: \`${file}\`\n\n- **Behavior F1**: It rejects.\n`,
			);
			// Before the fix, the slice is judged as it was reviewed.
			expect(accept(w.dir, "--check", S1, "--commit", w.Y).exitCode).toBe(0);
			const F = commit(w.dir, "src/a.mjs", "a\n", "fix");
			passedAt(w.dir, F, on(w));
			const out = accept(w.dir, S1, "--commit", F, "--unproven", "no time");
			expect(out.exitCode).toBe(1);
			expect(owedOf(out)).toEqual([
				{
					what: `fix1 owes its proofs: no commit names ${file}`,
					run: expect.stringContaining(`\`Review: ${file}\``),
				},
			]);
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
				`odin preflight --slice-file ${S1} --slice fix1 --base ${w.Y} --candidate ${F}`,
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
	/** Appends `text` as a line no reader can parse to the proof file `name`. */
	const tear = (w, text, name = "t.jsonl") =>
		appendFileSync(
			join(commonDirOf(w.dir), "odin", "proof", name),
			`\n${text}`,
		);

	it.each(["t.jsonl", "other.jsonl"])(
		"a torn line in %s that may be a newer proof is no pass: proving again repairs it",
		(name) => {
			const w = world(temp());
			passedAt(w.dir, w.Y, on(w));
			tear(w, '{"schema":1,"odi', name);
			const out = accept(w.dir, S1, "--commit", w.Y);
			expect(out.exitCode).toBe(1);
			expect(out.envelope.next).toBe(preflightOf(w));
			expect(out.envelope.diagnostics.join("\n")).toMatch(
				/unreadable line \d+ of .*may hold a newer proof/,
			);
			expect(recordsIn(w.dir)).toEqual([]);
			// The stand-in lines carry the time of a later proof.
			const at = new Date(Date.now() + 1000).toISOString();
			passedAt(w.dir, w.Y, { ...on(w), at });
			expect(accept(w.dir, S1, "--commit", w.Y).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it.each([
		["of another slice", (w) => `{"slice":"s9-v1","commit":"${w.Y}","te`],
		["of another commit", (w) => `{"slice":"parse-v1","commit":"${w.X}","te`],
	])(
		"a torn line %s blocks nothing",
		(_title, text) => {
			const w = world(temp());
			passedAt(w.dir, w.Y, on(w));
			tear(w, text(w));
			expect(accept(w.dir, S1, "--commit", w.Y).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"a torn line older than the proofs blocks nothing",
		() => {
			const w = world(temp());
			proofLine(w.dir, { commit: w.X });
			tear(w, '{"schema":1,"odi');
			passedAt(w.dir, w.Y, on(w));
			expect(accept(w.dir, S1, "--commit", w.Y).exitCode).toBe(0);
		},
		TIMEOUT,
	);

	it(
		"proofs of a contract changed and approved since do not count; older lines do, with a note",
		() => {
			const w = world(temp());
			const contract = contractHash(readFileSync(w.s1, "utf-8"), "parse-v1");
			passedAt(w.dir, w.Y, { ...on(w), contract });
			const check = () => accept(w.dir, "--check", S1, "--commit", w.Y);
			expect(check().exitCode).toBe(0);
			approved(w.dir, S1, sliceText().replace("1 -> 1", "1 -> 2"), [
				"parse-v1",
			]);
			const stale = check();
			expect(stale.exitCode).toBe(1);
			expect(stale.envelope.diagnostics.join("\n")).toContain(
				"parse-v1 changed after a proof of it was recorded",
			);
			passedAt(w.dir, w.Y, on(w));
			const old = check();
			expect(old.exitCode).toBe(0);
			expect(old.envelope.diagnostics.join("\n")).toContain(
				"from before odin kept which contract it was for",
			);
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
