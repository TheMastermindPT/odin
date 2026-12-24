// tests/proof-lineage.test.mjs: one answer to "which test is this now" (proof-lineage.mjs).
// Each written line is read once, against the commits its slice was built between, to one
// full test id; the lines are then replayed in order, so a chain of renames ends at one
// live test or a retirement for the next slice, for an old preflight run again and for a
// slice's own tests alike. What cannot be resolved stays guarded and is told. Real
// temporary git repositories, approvals and acceptances.

import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	clean,
	FILE,
	feature,
	jsFile,
	jsTest,
	KEEPS_A,
	KEEPS_B,
	NEW_A,
	OWN,
	OWN_LINE,
	S2_LINES,
	SLICES,
	sliceText,
	testLine,
	twoSlices,
} from "./helpers/earlier-slices.mjs";
import { put } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
afterEach(clean);

const PY = "tests/test_s2.py";
const NEWEST_A = "B1: keeps each a";
const touches = (from, to, { file = FILE, slice = "s2" } = {}) =>
	`- Touches ${slice}: ${file} :: ${from}${to === undefined ? "" : ` -> ${to}`} -- on purpose`;
const retires = (test, { file = FILE, slice = "s2" } = {}) =>
	`- Retires ${slice}: ${file} :: ${test} -- on purpose`;
const inContract = (n, ...lines) =>
	sliceText(n, OWN_LINE(n), { intent: `\n${lines.join("\n")}\n` });
/** A Python file: `{ TestA: ["test_x"] }`, or `"": [...]` for module functions. */
const py = (classes) =>
	Object.entries(classes)
		.map(([name, fns]) =>
			name === ""
				? fns.map((fn) => `def ${fn}():\n    assert True\n`).join("\n\n")
				: `class ${name}:\n${fns.map((fn) => `    def ${fn}(self):\n        assert True\n`).join("\n")}`,
		)
		.join("\n\n");

/** s2 built, then each of `steps` (`{ files, notes, retire, accept, log }`) as slice 4, 5
    and so on, each accepted unless told not to. */
const history = ({ files, contract = S2_LINES, steps }) => {
	const f = feature();
	const ranges = {};
	f.approve(2, sliceText(2, contract));
	ranges[2] = f.build(2, files);
	f.accept(2, ranges[2].candidate);
	steps.forEach((step, i) => {
		const n = i + 4;
		f.approve(n, inContract(n, ...(step.retire ?? [])));
		ranges[n] = f.build(n, { ...OWN(n), ...step.files });
		for (const line of step.notes ?? []) f.note(n, line);
		if (step.log) f.log(n, ranges[n]);
		if (step.accept !== false) f.accept(n, ranges[n].candidate);
	});
	/** The next slice after all of them, changing `change`. */
	const next = (change, ...lines) => {
		const n = steps.length + 4;
		f.approve(n, inContract(n, ...lines));
		return f.preflight(n, f.build(n, { ...OWN(n), ...change }));
	};
	const again = (n, last) =>
		f.preflight(n, {
			base: ranges[n].base,
			candidate: ranges[last].candidate,
		});
	return { f, ranges, next, again };
};

const statesOf = (r) =>
	r.earlierProofs.map((p) => [p.new_test ?? p.test, p.state]);

describe("one line names one full test id (1, 2)", () => {
	const PY_LINES =
		testLine("B1", "TestA::test_x", PY) + testLine("B2", "TestB::test_x", PY);

	it.each([
		["accepted", true],
		["not accepted, its commits unknown", false],
	])(
		"a method renamed in one class leaves its namesake of another class guarded (%s)",
		(_name, accept) => {
			const { next } = history({
				files: { [PY]: py({ TestA: ["test_x"], TestB: ["test_x"] }) },
				contract: PY_LINES,
				steps: [
					{
						files: { [PY]: py({ TestA: ["test_y"], TestB: ["test_x"] }) },
						notes: [touches("TestA::test_x", "TestA::test_y", { file: PY })],
						accept,
					},
				],
			});
			expect(
				statesOf(next({ [PY]: py({ TestC: ["test_z"] }) })).toSorted(),
			).toEqual([
				["TestA::test_y", "lost"],
				["TestB::test_x", "lost"],
			]);
		},
		TIMEOUT,
	);

	it(
		"two titles that end alike after `::` are two tests",
		() => {
			const [a, b, a2] = ["B1: a :: works", "B2: b :: works", "B1: a :: runs"];
			const { next } = history({
				files: { [FILE]: jsFile(a, b) },
				contract: testLine("B1", a, FILE) + testLine("B2", b, FILE),
				steps: [{ files: { [FILE]: jsFile(a2, b) }, notes: [touches(a, a2)] }],
			});
			expect(statesOf(next({ [FILE]: null })).toSorted()).toEqual([
				[a2, "lost"],
				[b, "lost"],
			]);
		},
		TIMEOUT,
	);

	it(
		"a bare rename that fits two methods is told, and the new one stays guarded",
		() => {
			const line = touches("test_x", "test_y", { file: PY });
			const { next } = history({
				files: { [PY]: py({ TestA: ["test_x"], TestB: ["test_x"] }) },
				contract: PY_LINES,
				steps: [
					{
						files: { [PY]: py({ TestA: ["test_y"], TestB: ["test_x"] }) },
						notes: [line],
					},
				],
			});
			const r = next({ [PY]: py({ TestC: ["test_z"] }) });
			expect(statesOf(r)).toEqual(
				expect.arrayContaining([
					["TestA::test_y", "lost"],
					["TestB::test_x", "lost"],
				]),
			);
			expect(r.diagnostics.join("\n")).toMatch(
				/earlier rename not followed \(.*more than one way.*\): .*04-s4\.md: - Touches s2: .*test_x -> test_y/,
			);
		},
		TIMEOUT,
	);

	it(
		"a later test that reuses the old title is not slice 2's",
		() => {
			const { next } = history({
				files: { [FILE]: jsFile(KEEPS_A) },
				contract: testLine("B1", KEEPS_A, FILE),
				steps: [
					{
						files: { [FILE]: jsFile(NEW_A) },
						notes: [touches(KEEPS_A, NEW_A)],
					},
					{ files: { [FILE]: jsFile(NEW_A, KEEPS_A) } },
				],
			});
			expect(statesOf(next({ [FILE]: null }))).toEqual([[NEW_A, "lost"]]);
		},
		TIMEOUT,
	);

	it(
		"an earlier slice's rename kept in the record its TDD Evidence links is followed (odin#71)",
		() => {
			const { f, next } = history({
				files: { [FILE]: jsFile(KEEPS_A) },
				contract: testLine("B1", KEEPS_A, FILE),
				steps: [
					{
						files: { [FILE]: jsFile(NEW_A) },
						notes: ["- Evidence: [s4 record](evidence/s4.md)"],
					},
				],
			});
			put(f.dir, `${SLICES}/evidence/s4.md`, `${touches(KEEPS_A, NEW_A)}\n`);
			expect(statesOf(next({ [FILE]: null }))).toEqual([[NEW_A, "lost"]]);
		},
		TIMEOUT,
	);

	it(
		"a rename whose slice has no known commits guards both titles and is told",
		() => {
			const line = touches(KEEPS_A, NEW_A);
			const { next } = history({
				files: { [FILE]: jsFile(KEEPS_A) },
				contract: testLine("B1", KEEPS_A, FILE),
				steps: [
					{
						files: { [FILE]: jsFile(NEW_A) },
						notes: [line],
						accept: false,
					},
				],
			});
			const r = next({ [FILE]: null });
			expect(statesOf(r)).toEqual([[NEW_A, "lost"]]);
			expect(r.diagnostics).toContain(
				`earlier rename not followed (the commits its slice was built between are not known: it has no saved preflight, nor an acceptance with another before it): ${SLICES}/04-s4.md: ${line}`,
			);
		},
		TIMEOUT,
	);

	it(
		"a saved preflight places a slice that is not accepted (the fast lane)",
		() => {
			const { next } = history({
				files: { [FILE]: jsFile(KEEPS_A) },
				contract: testLine("B1", KEEPS_A, FILE),
				steps: [
					{
						files: { [FILE]: jsFile(NEW_A) },
						notes: [touches(KEEPS_A, NEW_A)],
						accept: false,
						log: true,
					},
				],
			});
			const r = next({ [FILE]: null });
			expect(statesOf(r)).toEqual([[NEW_A, "lost"]]);
			expect(r.diagnostics.join("\n")).not.toContain("not followed");
		},
		TIMEOUT,
	);

	const two = py({ TestA: ["test_x"], TestB: ["test_x"] });
	const bare = (line, change, { approved = false } = {}) =>
		twoSlices({
			files: { [PY]: two },
			contract: PY_LINES,
			retires: approved ? line : "",
			change: { [PY]: change },
		});
	const UNCLEAR = (line) =>
		`line reads more than one way, so it counts for none: ${line}`;

	it(
		"a bare function name retires nothing when two methods have it",
		() => {
			const line = retires("test_x", { file: PY });
			const r = bare(line, "# none\n", { approved: true }).check();
			expect(statesOf(r)).toEqual([
				["TestA::test_x", "lost"],
				["TestB::test_x", "lost"],
			]);
			expect(r.diagnostics).toContain(UNCLEAR(line));
		},
		TIMEOUT,
	);

	it(
		"a bare function name acknowledges nothing when two methods have it, one touched",
		() => {
			const line = touches("test_x", undefined, { file: PY });
			const { f, check } = bare(line, two.replace("True", "not False"));
			f.note(4, line);
			const r = check();
			expect(r.earlierProofs.map((p) => [p.test, p.acknowledged])).toEqual([
				["TestA::test_x", false],
			]);
			expect(r.diagnostics).toContain(UNCLEAR(line));
		},
		TIMEOUT,
	);

	it(
		"an exact name wins over the methods that share it",
		() => {
			const { f, check } = twoSlices({
				files: { [PY]: py({ "": ["test_x"], TestB: ["test_x"] }) },
				contract: testLine("B1", "test_x", PY),
				change: {
					[PY]: py({ "": ["test_x"], TestB: ["test_x"] }).replaceAll(
						"True",
						"not False",
					),
				},
			});
			f.note(4, touches("test_x", undefined, { file: PY }));
			expect(
				check().earlierProofs.map((p) => [p.test, p.acknowledged]),
			).toEqual([
				["test_x", true],
				["TestB::test_x", false],
			]);
		},
		TIMEOUT,
	);
});

describe("a proof titled outside a plain test call (3)", () => {
	it.each([
		["describe", "deleted", null],
		["dbTest", "deleted", null],
		["describe", "moved out of the tests", "src/s2.mjs"],
	])(
		"its %s file %s is lost, not absent",
		(call, _name, target) => {
			const text = `${call}("${KEEPS_A}", () => {\n\tit("works", () => {});\n});\n`;
			const { check } = twoSlices({
				files: { [FILE]: text },
				contract: testLine("B1", KEEPS_A, FILE),
				change: { [FILE]: null, ...(target ? { [target]: text } : {}) },
			});
			const r = check();
			expect(statesOf(r)).toEqual([[KEEPS_A, "lost"]]);
			expect(r.outcome).toBe("findings");
		},
		TIMEOUT,
	);
});

describe("an old preflight run again follows every later slice (4)", () => {
	const CHAIN = [
		{
			files: { [FILE]: jsFile(NEW_A, KEEPS_B) },
			notes: [touches(KEEPS_A, NEW_A)],
		},
		{
			files: { [FILE]: jsFile(NEWEST_A, KEEPS_B) },
			notes: [touches(NEW_A, NEWEST_A)],
		},
	];
	const withThree = ({ steps, ...rest }) =>
		history({ ...rest, steps: [{}, ...steps] });
	const files = { [FILE]: jsFile(KEEPS_A, KEEPS_B) };

	it(
		"a chain of renames, for a slice in between and for slice 2's own test",
		() => {
			const { again } = withThree({ files, steps: CHAIN });
			const r = again(4, 6);
			expect(r.earlierProofs).toEqual([
				expect.objectContaining({
					test: KEEPS_A,
					new_test: NEWEST_A,
					state: "touched",
					acknowledged: true,
				}),
			]);
			expect(r.outcome).toBe("partial");
			const own = again(2, 6);
			expect(own.findings).toEqual([]);
			expect(own.outcome).toBe("partial");
			expect(own.reprove.join("\n")).toContain(NEWEST_A);
		},
		TIMEOUT,
	);

	it(
		"a chain whose first rename is the slice's own",
		() => {
			const { again } = history({ files, steps: CHAIN });
			expect(again(4, 5).earlierProofs).toEqual([
				expect.objectContaining({ test: KEEPS_A, new_test: NEWEST_A }),
			]);
		},
		TIMEOUT,
	);

	it(
		"a rename, then a retirement of the new test",
		() => {
			const { again } = withThree({
				files,
				steps: [
					CHAIN[0],
					{ files: { [FILE]: jsTest(KEEPS_B, 2) }, retire: [retires(NEW_A)] },
				],
			});
			expect(statesOf(again(4, 6))).toEqual([[KEEPS_A, "retired"]]);
			expect(again(2, 6).findings).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a line that names the new file when git sees a deletion",
		() => {
			const moved = "tests/moved.test.mjs";
			const { again } = withThree({
				files: { [FILE]: jsFile(KEEPS_A) },
				contract: testLine("B1", KEEPS_A, FILE),
				steps: [
					{
						files: { [FILE]: null, [moved]: `// new\n${jsTest(NEW_A, 99)}` },
						notes: [touches(KEEPS_A, NEW_A, { file: moved })],
					},
				],
			});
			expect(again(4, 5).earlierProofs).toEqual([
				expect.objectContaining({ new_file: moved, new_test: NEW_A }),
			]);
			expect(again(2, 5).findings).toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a chain broken by a silent deletion stays lost",
		() => {
			const { again } = withThree({
				files,
				steps: [CHAIN[0], { files: { [FILE]: jsTest(KEEPS_B, 2) } }],
			});
			expect(statesOf(again(4, 6))).toEqual([[KEEPS_A, "lost"]]);
			expect(again(2, 6).findings).not.toEqual([]);
		},
		TIMEOUT,
	);

	it(
		"a slice accepted before the base is not a later one, however often accepted (6)",
		() => {
			const f = feature();
			f.approve(2, sliceText(2, S2_LINES));
			f.accept(2, f.build(2, files).candidate);
			f.approve(4, inContract(4, retires(KEEPS_B)));
			f.accept(4, f.build(4, OWN(4)).candidate);
			f.approve(5, sliceText(5, OWN_LINE(5)));
			const five = f.build(5, { ...OWN(5), [FILE]: jsFile(KEEPS_A) });
			expect(statesOf(f.preflight(5, five))).toEqual([[KEEPS_B, "lost"]]);
			f.accept(4, five.candidate);
			expect(statesOf(f.preflight(5, five))).toEqual([[KEEPS_B, "lost"]]);
		},
		TIMEOUT,
	);
});

describe("a file the base cannot be read in (5)", () => {
	const OPEN = `it("broken", () => {\n`;

	it(
		"refuses a new test that may already have been there",
		() => {
			const other = "tests/other.test.mjs";
			const { f, check } = twoSlices({
				extra: { [other]: `${jsTest(NEW_A)}${OPEN}` },
				change: { [FILE]: jsFile(NEW_A, KEEPS_B), [other]: "// emptied\n" },
			});
			const line = touches(KEEPS_A, NEW_A);
			f.note(4, line);
			const r = check();
			expect(statesOf(r)).toEqual([[KEEPS_A, "lost"]]);
			expect(r.diagnostics).toContain(
				`rename does not count (${other} cannot be scanned at the base, so "${NEW_A}" may be an old test): ${line}`,
			);
		},
		TIMEOUT,
	);

	it(
		"refuses a Touches line whose title cannot be told there",
		() => {
			const long = `${KEEPS_A} -- twice`;
			const text = `${jsFile(KEEPS_A, long)}${OPEN}`;
			const { f, check } = twoSlices({
				files: { [FILE]: text },
				contract: testLine("B1", KEEPS_A, FILE),
				change: { [FILE]: text.replace("toBe(1)", "toBe(7)") },
			});
			const line = touches(long);
			f.note(4, line);
			const r = check();
			const owes = ({ reprovePin }) =>
				reprovePin.some((call) => call.endsWith(`::${KEEPS_A}'`));
			expect(r.earlierProofs).toEqual([]);
			expect(owes(r)).toBe(true);
			expect(r.diagnostics).toContain(
				`line does not count (${FILE} cannot be scanned at the base, so the title it names cannot be told): ${line}`,
			);
			f.note(4, touches(KEEPS_A));
			const told = check();
			expect(told.earlierProofs[0].acknowledged).toBe(true);
			expect(owes(told)).toBe(false);
		},
		TIMEOUT,
	);
});

const A_GONE = { [FILE]: jsTest(KEEPS_B, 2) };
const IGNORED = (why, line) => `retirement does not count (${why}): ${line}`;

describe("a retirement needs a human answer on record (7)", () => {
	const UNANSWERED =
		"no human answer is on record for the approval: ask the developer, then run `odin approve record` again";
	const line = retires(KEEPS_A);

	it.each([
		["recorded without an answer", false],
		["kept from before answers were recorded", true],
	])(
		"an approval %s retires nothing",
		(_name, legacy) => {
			const { f, check } = twoSlices({
				change: A_GONE,
				four: (f) => {
					const copy = f.approve(4, inContract(4, line), { human: false });
					if (legacy) rmSync(copy.replace(/\.md$/, ".json"));
				},
			});
			const r = check();
			expect(statesOf(r)).toEqual([[KEEPS_A, "lost"]]);
			expect(r.diagnostics).toContain(IGNORED(UNANSWERED, line));
			// The same contract, recorded again after the developer answered.
			f.approve(4, readFileSync(f.path(4), "utf-8"));
			expect(statesOf(check())).toEqual([[KEEPS_A, "retired"]]);
		},
		TIMEOUT,
	);

	it(
		"one of a later slice retires nothing either, for another slice or for slice 2",
		() => {
			const f = feature();
			f.approve(2, sliceText(2, S2_LINES));
			const two = f.build(2, { [FILE]: jsFile(KEEPS_A, KEEPS_B) });
			f.accept(2, two.candidate);
			f.approve(3, sliceText(3, OWN_LINE(3)));
			const three = f.build(3, OWN(3));
			f.accept(3, three.candidate);
			f.approve(4, inContract(4, line), { human: false });
			const { candidate } = f.build(4, { ...OWN(4), ...A_GONE });
			f.accept(4, candidate);
			const r = f.preflight(3, { base: three.base, candidate });
			expect(statesOf(r)).toEqual([[KEEPS_A, "lost"]]);
			expect(r.diagnostics).toContain(
				`retirements of the later slice ${SLICES}/04-s4.md do not count (${UNANSWERED})`,
			);
			expect(f.preflight(2, { base: two.base, candidate }).findings).toEqual([
				`missing-test-title: B1 ${FILE} :: ${KEEPS_A}`,
			]);
		},
		TIMEOUT,
	);
});

describe("a slice's own tests follow the same rules (8)", () => {
	it(
		"one new test never stands for two own ones, and an old one for none",
		() => {
			const both = history({
				files: { [FILE]: jsFile(KEEPS_A, KEEPS_B) },
				steps: [
					{
						files: { [FILE]: jsFile(NEW_A) },
						notes: [touches(KEEPS_A, NEW_A), touches(KEEPS_B, NEW_A)],
					},
				],
			});
			expect(both.again(2, 4).findings).toHaveLength(2);
			const old = history({
				files: { [FILE]: jsFile(KEEPS_A, KEEPS_B) },
				steps: [{ files: A_GONE, notes: [touches(KEEPS_A, KEEPS_B)] }],
			});
			expect(old.again(2, 4).findings).toEqual([
				`missing-test-title: B1 ${FILE} :: ${KEEPS_A}`,
			]);
		},
		TIMEOUT,
	);

	it(
		"each test of a behavior is settled on its own",
		() => {
			const more = "B1: and more";
			const run = (...lines) =>
				history({
					files: { [FILE]: jsFile(KEEPS_A, more) },
					contract: "- **Behavior B1**: in `tests/s2.test.mjs`.\n",
					steps: [{ files: { [FILE]: "// none\n" }, retire: lines }],
				}).again(2, 4).findings;
			expect(run(retires(KEEPS_A))).toEqual([
				`missing-test-title: B1 ${FILE} :: ${more}`,
			]);
			expect(run(retires(KEEPS_A), retires(more))).toEqual([]);
		},
		TIMEOUT,
	);
});

describe("what a rename may not name (9, 13)", () => {
	it.each([
		["a Test line", testLine("B1", NEW_A, FILE)],
		["a behavior ID", "- **Behavior B1**: the new one.\n"],
	])(
		"the current slice's own test, named by %s, is no rename",
		(_name, contract) => {
			const { f, check } = twoSlices({
				four: (f) => f.approve(4, sliceText(4, contract)),
				run: (dir) => rmSync(join(dir, FILE)),
				change: {
					"tests/s4.test.mjs": "// helper\n",
					[FILE]: jsFile(NEW_A, KEEPS_B),
				},
			});
			const line = touches(KEEPS_A, NEW_A);
			f.note(4, line);
			const r = check();
			expect(statesOf(r)).toEqual([[KEEPS_A, "lost"]]);
			expect(r.diagnostics).toContain(
				`rename does not count ("${NEW_A}" is this slice's own test in its contract): ${line}`,
			);
		},
		TIMEOUT,
	);

	it.each([
		["a test that is still there", touches(KEEPS_B, NEW_A)],
		["no test", touches("B1: keeps", NEW_A)],
		["an unknown slice", touches(KEEPS_A, NEW_A, { slice: "s9" })],
	])(
		"a line that renames %s is told",
		(_name, line) => {
			const { f, check } = twoSlices({
				change: { [FILE]: jsFile(NEW_A, KEEPS_B) },
			});
			f.note(4, line);
			expect(check().diagnostics).toContain(
				`rename names no lost earlier test: ${line}`,
			);
		},
		TIMEOUT,
	);
});

describe("every ignored retirement is told (10, 12)", () => {
	const line = retires(KEEPS_A);
	it.each([
		["a code fence", `\`\`\`text\n${line}\n\`\`\``, "inside a code fence"],
		["an HTML comment", `<!--\n${line}\n-->`, "inside an HTML comment"],
		[
			"a fix round's contract above the append-only sections",
			`### Test Contract: fix1\n\n${line}\n`,
			"a fix round's contract never retires a test",
		],
	])(
		"in %s",
		(_name, text, why) => {
			const r = twoSlices({ change: A_GONE, retires: text }).check();
			expect(statesOf(r)).toEqual([[KEEPS_A, "lost"]]);
			expect(r.diagnostics).toContain(IGNORED(why, line));
		},
		TIMEOUT,
	);

	it(
		"in the frontmatter",
		() => {
			const { f, check } = twoSlices({ change: A_GONE });
			writeFileSync(
				f.path(4),
				readFileSync(f.path(4), "utf-8").replace(
					"status: in-progress\n",
					`status: in-progress\nlast_updated_note: |\n  ${line}\n`,
				),
			);
			expect(check().diagnostics).toContain(
				IGNORED("in the frontmatter", line),
			);
		},
		TIMEOUT,
	);

	it(
		"a comment mark inside a code span hides nothing after it",
		() => {
			const r = twoSlices({
				change: A_GONE,
				retires: `It writes \`<!--\` first.\n\n${line}`,
			}).check();
			expect(statesOf(r)).toEqual([[KEEPS_A, "retired"]]);
		},
		TIMEOUT,
	);
});

describe("a replayed line is judged where it was written (14, 15, 16)", () => {
	const files = { [FILE]: jsFile(KEEPS_A, KEEPS_B) };

	it(
		"a rename its own slice refuses gives way to that slice's retirement",
		() => {
			const { again } = history({
				files,
				steps: [
					{},
					{ files: { [FILE]: jsFile(KEEPS_A, KEEPS_B, NEW_A) } },
					{
						files: { [FILE]: jsFile(KEEPS_B, KEEPS_B, NEW_A) },
						notes: [touches(KEEPS_A, NEW_A)],
						retire: [retires(KEEPS_A)],
					},
				],
			});
			// New since slice 4's base, but not since slice 6's.
			expect(statesOf(again(4, 6))[0]).toEqual([KEEPS_A, "retired"]);
		},
		TIMEOUT,
	);

	it.each([
		["a changed test", KEEPS_A, KEEPS_A, undefined],
		["a renamed test", NEW_A, NEW_A, NEW_A],
	])(
		"%s that slice 5 changes again needs slice 5's own reason",
		(_name, four, five, to) => {
			const run = (...notes) =>
				history({
					files,
					steps: [
						{},
						{
							files: { [FILE]: jsTest(four, 8) + jsTest(KEEPS_B, 2) },
							notes: [touches(KEEPS_A, to)],
						},
						{
							files: { [FILE]: jsTest(five, 9) + jsTest(KEEPS_B, 2) },
							notes,
						},
					],
				}).again(4, 6);
			expect(run().earlierProofs[0]).toMatchObject({ acknowledged: false });
			expect(run().outcome).toBe("findings");
			expect(run(touches(five)).earlierProofs[0]).toMatchObject({
				acknowledged: true,
			});
		},
		TIMEOUT,
	);

	it(
		"an unclear line of the current slice does not stop the lookup in later ones",
		() => {
			const gone = jsFile("B1: x", "B1: x -- y", NEW_A) + jsTest(KEEPS_B, 2);
			const { again } = history({
				files,
				steps: [
					{ notes: [touches(KEEPS_A, "B1: x -- y")] },
					{ files: { [FILE]: gone }, notes: [touches(KEEPS_A, NEW_A)] },
				],
			});
			expect(statesOf(again(4, 5))[0]).toEqual([NEW_A, "touched"]);
		},
		TIMEOUT,
	);
});

describe("paths and titles that only look alike (18, 19)", () => {
	const A = "tests/a.test.mjs";
	const PKG = "pkg/tests/a.test.mjs";
	const MOVED = "pkg/tests/b.test.mjs";

	it.each([
		["renamed", { [A]: null, [PKG]: null, [MOVED]: jsFile("other") }, MOVED],
		["kept", { [A]: null }, PKG],
	])(
		"a deleted test file is never another package's %s one",
		(_name, four, other) => {
			const { next } = history({
				files: { [A]: jsFile("mine"), [PKG]: jsFile("other") },
				contract: testLine("B1", undefined, A),
				steps: [{ files: four }],
			});
			const r = next({ [other]: jsTest("other", 7) });
			expect(r.earlierProofs).toEqual([]);
			expect(r.diagnostics).toContain(
				`earlier proof already absent at base: s2 ${A}`,
			);
		},
		TIMEOUT,
	);

	it(
		"a rename T -> N is followed beside a test titled `T -> N`",
		() => {
			const both = `${KEEPS_A} -> ${NEW_A}`;
			const { next } = history({
				files: { [FILE]: jsFile(KEEPS_A, both) },
				contract: testLine("B1", KEEPS_A, FILE) + testLine("B2", both, FILE),
				steps: [
					{
						files: { [FILE]: jsTest(NEW_A, 1) + jsTest(both, 2) },
						notes: [touches(KEEPS_A, NEW_A)],
					},
				],
			});
			expect(statesOf(next({ [FILE]: null })).toSorted()).toEqual([
				[both, "lost"],
				[NEW_A, "lost"],
			]);
		},
		TIMEOUT,
	);
});

describe("what an approved copy holds (20, 21)", () => {
	it(
		"a heading inside an HTML comment starts no section",
		() => {
			const r = twoSlices({
				change: A_GONE,
				retires: `<!--\n## Developer Context\n-->\n\n${retires(KEEPS_A)}`,
			}).check();
			expect(statesOf(r)).toEqual([[KEEPS_A, "retired"]]);
		},
		TIMEOUT,
	);

	it(
		"a tampered copy is broken, also when the contract reopened since",
		() => {
			const { check } = twoSlices({
				change: A_GONE,
				four: (f) => {
					const copy = f.approve(4, inContract(4, retires(KEEPS_A)));
					rmSync(copy.replace(/\.md$/, ".json"));
					writeFileSync(
						copy,
						readFileSync(copy, "utf-8").replace("does its part", "does less"),
					);
				},
			});
			expect(() => check()).toThrow(
				/approved copy does not match the content hash in its name/,
			);
		},
		TIMEOUT,
	);
});
