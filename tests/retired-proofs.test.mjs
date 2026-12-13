// tests/retired-proofs.test.mjs: how a later slice renames or retires a test of an
// earlier approved slice (proof-acks.mjs, approved-retirements.mjs, later-slices.mjs). A
// rename counts only when the new test is live at the candidate and new since the base; a
// retirement only when the approved contract of the slice names it, so an agent never
// authorizes itself. Later slices and a re-run of an old preflight read both. Real
// temporary git repositories, approvals and acceptances.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { recordAcceptance } from "../skills/_shared/acceptance.mjs";
import { recordApproval } from "../skills/_shared/approval.mjs";
import { runPreflight } from "../skills/_shared/slice-preflight.mjs";
import { validate } from "./helpers/json-schema.ts";
import { git, initRepo, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const ODIN = join(dirname(fileURLToPath(import.meta.url)), "..", "bin", "odin");
const TIMEOUT = scaled(120_000);
const SLICES = ".odin/artifacts/features/demo/slices";
const EVIDENCE = ".odin/evidence/features/demo/slices";
const { temp, clean } = temps("odin-retired-");
afterEach(clean);

const LONG_DASH = "\u2014";
const FILE = "tests/s2.test.mjs";
const KEEPS_A = "B1: keeps a";
const KEEPS_B = "B2: keeps b";
const NEW_A = "B1: keeps every a";

const jsTest = (title, value = 1, head = "it") =>
	`${head}(${JSON.stringify(title)}, () => {\n\texpect(${value}).toBe(${value});\n});\n`;
const jsFile = (...titles) =>
	titles.map((title, i) => jsTest(title, i + 1)).join("\n");
/** A file long enough that git still sees a rename when its one title changes. */
const longTest = (title) =>
	`it("${title}", () => {\n${"\texpect(1).toBe(1);\n".repeat(12)}});\n`;
const testLine = (id, title, file) =>
	`- **Behavior ${id}**: it holds.\n  - Test: ${title === undefined ? "" : `\`${title}\` -> `}\`${file}\`\n  - Expected red: missing\n`;

/** A slice file: `contract` under its Test Contract, `intent` above it. */
const sliceText = (n, contract, { intent = "", front = "" } = {}) => `---
date: d
author: a
commit: c
branch: b
repository: r
status: in-progress
${front}---
# Slice s${n}

## Next Slice

s${n} does its part.
${intent}
### Test Contract: s${n}

${contract}
## Developer Context

- 2026-11-24: the developer approved s${n}.

## TDD Evidence (implement)

- s${n}: red, then green.
`;

const OWN = (n) => ({ [`tests/s${n}.test.mjs`]: jsFile(`B1: s${n} thing`) });
const OWN_LINE = (n) =>
	testLine("B1", `B1: s${n} thing`, `tests/s${n}.test.mjs`);
const S2_LINES = [
	testLine("B1", KEEPS_A, FILE),
	testLine("B2", KEEPS_B, FILE),
].join("");

/** The feature demo on feat/demo; `.odin/` is ignored. */
const feature = () => {
	const dir = join(temp(), "app");
	initRepo(dir);
	git(dir, "config", "core.autocrlf", "false");
	put(dir, ".git/info/exclude", ".odin/\n");
	git(dir, "switch", "-q", "-c", "feat/demo");
	const head = () => git(dir, "rev-parse", "HEAD");
	const path = (n) => join(dir, SLICES, `0${n}-s${n}.md`);
	const write = (n, text) => put(dir, `${SLICES}/0${n}-s${n}.md`, text);
	const approve = (n, text) => {
		write(n, text);
		const r = recordApproval(path(n), [`s${n}`], dir);
		expect(r).toMatchObject({ decision: "recorded" });
		return r.copy;
	};
	/** Commit slice `n`: `files` written (null deletes), after `run(dir)`. */
	const build = (n, files = {}, run = () => {}) => {
		const base = head();
		run(dir);
		for (const [name, text] of Object.entries(files))
			if (text === null) rmSync(join(dir, name));
			else put(dir, name, text);
		git(dir, "add", "-A");
		git(dir, "commit", "-q", "-m", `s${n}`);
		return { base, candidate: head() };
	};
	const note = (n, line) => appendFileSync(path(n), `\n${line}\n`);
	const accept = (n, commit) =>
		expect(recordAcceptance(path(n), commit, dir).decision).toBe("recorded");
	const preflight = (n, { base, candidate }, options = {}) =>
		runPreflight({
			artifact: path(n),
			slice: `s${n}`,
			base,
			candidate,
			cwd: dir,
			...options,
		});
	return { dir, head, path, write, approve, build, note, accept, preflight };
};

/** s2 built with `files` and `contract`, then s4 approved with `retires` in its contract
    and built with `change`. */
const twoSlices = ({
	files = { [FILE]: jsFile(KEEPS_A, KEEPS_B) },
	contract = S2_LINES,
	extra = {},
	retires = "",
	four = (f) =>
		f.approve(4, sliceText(4, OWN_LINE(4), { intent: `\n${retires}\n` })),
	change = {},
	run,
} = {}) => {
	const f = feature();
	for (const [name, text] of Object.entries(extra)) put(f.dir, name, text);
	f.approve(2, sliceText(2, contract));
	const two = f.build(2, files);
	four(f);
	const range = f.build(4, { ...OWN(4), ...change }, run);
	return { f, two, four: range, check: (o) => f.preflight(4, range, o) };
};

const lost = (test, file = FILE) => ({
	slice: "s2",
	file,
	test,
	state: "lost",
});
const renameLine = (to, { from = KEEPS_A, file = FILE, dash = "--" } = {}) =>
	`- Touches s2: ${file} :: ${from} -> ${to} ${dash} says what it checks`;
const retireLine = (test = KEEPS_A, file = FILE, dash = "--") =>
	`- Retires s2: ${file}${test === null ? "" : ` :: ${test}`} ${dash} that state is gone`;
const RENAMED = { [FILE]: jsFile(NEW_A, KEEPS_B) };
const A_GONE = { [FILE]: jsFile(KEEPS_B).replaceAll("1", "2") };

describe("a renamed earlier test", () => {
	it.each([["--"], [LONG_DASH]])(
		"is touched, carries its new title and reruns it (separator %s)",
		(dash) => {
			const { f, check } = twoSlices({ change: RENAMED });
			expect(check().earlierProofs).toEqual([lost(KEEPS_A)]);
			f.note(4, renameLine(NEW_A, { dash }));
			const r = check();
			expect(r.earlierProofs).toEqual([
				{
					slice: "s2",
					file: FILE,
					test: KEEPS_A,
					state: "touched",
					new_test: NEW_A,
					acknowledged: true,
					rerun: `vitest run ${FILE} -t '${NEW_A}'`,
				},
			]);
			expect(r.findings).toEqual([]);
			expect(r.outcome).toBe("partial");
		},
		TIMEOUT,
	);

	const MOVED = "tests/moved.test.mjs";
	it.each([
		["git sees the rename, the line names the old file", longTest, FILE],
		["git sees the rename, the line names the new file", longTest, MOVED],
		["git sees a deletion, the line names the new file", jsFile, MOVED],
	])(
		"counts when its file was renamed too: %s",
		(_name, text, file) => {
			const { f, check } = twoSlices({
				files: { [FILE]: text(KEEPS_A) },
				contract: testLine("B1", KEEPS_A, FILE),
				change: {
					[FILE]: null,
					[MOVED]:
						text === jsFile ? `// all new\n${jsTest(NEW_A, 99)}` : text(NEW_A),
				},
			});
			f.note(4, renameLine(NEW_A, { file }));
			expect(check().earlierProofs).toEqual([
				{
					slice: "s2",
					file: FILE,
					test: KEEPS_A,
					state: "touched",
					new_file: MOVED,
					new_test: NEW_A,
					acknowledged: true,
					rerun: `vitest run ${MOVED} -t '${NEW_A}'`,
				},
			]);
		},
		TIMEOUT,
	);

	const OLD = "B9: an old test";
	it.each([
		["missing", "B1: nowhere", RENAMED, `no test "B1: nowhere" in ${FILE}`],
		[
			"skipped",
			NEW_A,
			{ [FILE]: jsTest(NEW_A, 1, "it.skip") + jsTest(KEEPS_B, 2) },
			`"${NEW_A}" is skipped or gated in ${FILE}`,
		],
		[
			"gated",
			NEW_A,
			{ [FILE]: jsTest(NEW_A, 1, "it.runIf(x)") + jsTest(KEEPS_B, 2) },
			`"${NEW_A}" is skipped or gated in ${FILE}`,
		],
		[
			"commented out",
			NEW_A,
			{ [FILE]: `/*\n${jsTest(NEW_A)}*/\n${jsTest(KEEPS_B, 2)}` },
			`"${NEW_A}" is only in a comment in ${FILE}`,
		],
		[
			"a test of the same file at the base",
			KEEPS_B,
			A_GONE,
			`"${KEEPS_B}" was already a test at the base, in ${FILE}`,
		],
		[
			"an old test moved in from another file",
			OLD,
			{
				[FILE]: jsFile(OLD, KEEPS_B),
				"tests/old.test.mjs": "// moved\n",
			},
			`"${OLD}" was already a test at the base, in tests/old.test.mjs`,
		],
	])(
		"stays lost when the new test is %s, and says why",
		(_name, to, change, why) => {
			const { f, check } = twoSlices({
				change,
				extra: { "tests/old.test.mjs": jsFile(OLD) },
			});
			const line = renameLine(to);
			f.note(4, line);
			const r = check();
			expect(r.earlierProofs).toContainEqual(lost(KEEPS_A));
			expect(r.outcome).toBe("findings");
			expect(r.diagnostics).toContain(
				`rename does not count (${why}): ${line}`,
			);
		},
		TIMEOUT,
	);

	it(
		"one new test never stands for two lost ones",
		() => {
			const { f, check } = twoSlices({ change: { [FILE]: jsFile(NEW_A) } });
			f.note(4, renameLine(NEW_A));
			f.note(4, renameLine(NEW_A, { from: KEEPS_B }));
			const r = check();
			expect(r.earlierProofs).toEqual([lost(KEEPS_A), lost(KEEPS_B)]);
			expect(r.diagnostics.join("\n")).toContain(
				`several earlier tests name the one new test ${FILE} :: ${NEW_A}`,
			);
		},
		TIMEOUT,
	);

	it(
		"a title holding ->, -- and :: is read whole, in either place",
		() => {
			const from = "B1: a -> b -- c :: d";
			const to = "B1: x :: y -- z -> w";
			const { f, check } = twoSlices({
				files: { [FILE]: jsFile(from) },
				contract: "- **Behavior B1**: it holds in `tests/s2.test.mjs`.\n",
				change: { [FILE]: jsFile(to) },
			});
			f.note(4, renameLine(to, { from }));
			expect(check().earlierProofs).toEqual([
				expect.objectContaining({ test: from, new_test: to }),
			]);
		},
		TIMEOUT,
	);

	it(
		"a line that fits two new tests counts for none, and says so",
		() => {
			const { f, check } = twoSlices({
				change: { [FILE]: jsFile("B1: x", "B1: x -- y", KEEPS_B) },
			});
			const line = `- Touches s2: ${FILE} :: ${KEEPS_A} -> B1: x -- y -- why`;
			f.note(4, line);
			const r = check();
			expect(r.earlierProofs).toContainEqual(lost(KEEPS_A));
			expect(r.diagnostics).toContain(
				`line reads more than one way, so it counts for none: ${line}`,
			);
		},
		TIMEOUT,
	);

	it(
		"a Touches line for the longer title never acknowledges the shorter one",
		() => {
			const long = `${KEEPS_A} -- twice`;
			const { f, check } = twoSlices({
				files: { [FILE]: jsFile(KEEPS_A, long) },
				contract: testLine("B1", KEEPS_A, FILE) + testLine("B2", long, FILE),
				change: { [FILE]: jsTest(KEEPS_A, 8) + jsTest(long, 9) },
			});
			f.note(4, `- Touches s2: ${FILE} :: ${long} -- new numbers`);
			const acknowledged = () =>
				check().earlierProofs.map((p) => [p.test, p.acknowledged]);
			expect(acknowledged()).toEqual([
				[KEEPS_A, false],
				[long, true],
			]);
			f.note(4, `- Touches s2: ${FILE} :: ${KEEPS_A} -- new numbers`);
			expect(acknowledged()).toEqual([
				[KEEPS_A, true],
				[long, true],
			]);
		},
		TIMEOUT,
	);

	it(
		"a Python method may be named by its function, and reruns by node id",
		() => {
			const py = (name) =>
				`class TestCart:\n    def ${name}(self):\n        assert True\n`;
			const { f, check } = twoSlices({
				files: { "tests/test_s2.py": py("test_b1_a") },
				contract: testLine("B1", "test_b1_a", "tests/test_s2.py"),
				change: { "tests/test_s2.py": py("test_b1_every_a") },
			});
			f.note(
				4,
				renameLine("test_b1_every_a", {
					from: "test_b1_a",
					file: "tests/test_s2.py",
				}),
			);
			expect(check().earlierProofs).toEqual([
				expect.objectContaining({
					state: "touched",
					new_test: "TestCart::test_b1_every_a",
					rerun: "pytest tests/test_s2.py::TestCart::test_b1_every_a",
				}),
			]);
		},
		TIMEOUT,
	);

	it(
		"one written only in an evidence file counts, and says later preflights miss it",
		() => {
			const { f, four, check } = twoSlices({ change: RENAMED });
			put(f.dir, "run.log", `at ${four.candidate}\n${renameLine(NEW_A)}\n`);
			const r = check({ evidence: ["run.log"] });
			expect(r.outcome).toBe("partial");
			expect(r.diagnostics).toContain(
				`rename is only in an evidence file, which later preflights do not read (add it to \`## TDD Evidence (implement)\`): ${renameLine(NEW_A)}`,
			);
		},
		TIMEOUT,
	);
});

const NOT_APPROVED = (line) =>
	`retirement does not count (only the approved contract of the slice can retire a test, never TDD evidence, Developer Context or Follow-up): ${line}`;

describe("a retired earlier test", () => {
	it.each([["--"], [LONG_DASH]])(
		"named by the approved contract reads uncertain (separator %s)",
		(dash) => {
			const { check } = twoSlices({
				change: A_GONE,
				retires: retireLine(KEEPS_A, FILE, dash),
			});
			const r = check();
			expect(r.earlierProofs).toContainEqual({
				slice: "s2",
				file: FILE,
				test: KEEPS_A,
				state: "retired",
				acknowledged: true,
			});
			expect(r.findings).toEqual([]);
			expect(r.outcome).toBe("partial");
		},
		TIMEOUT,
	);

	it(
		"a whole-file test is retired by its file, and that line retires no titled test",
		() => {
			const whole = "tests/whole.test.mjs";
			const { check } = twoSlices({
				files: { [FILE]: jsFile(KEEPS_A), [whole]: jsFile("any") },
				contract:
					testLine("B1", KEEPS_A, FILE) + testLine("B2", undefined, whole),
				change: { [FILE]: null, [whole]: null },
				retires: [retireLine(null, whole), retireLine(null)].join("\n"),
			});
			const r = check();
			expect(r.earlierProofs).toEqual([
				lost(KEEPS_A),
				{ slice: "s2", file: whole, state: "retired", acknowledged: true },
			]);
			expect(r.diagnostics).toContain(
				`retirement names no test of an earlier slice: ${retireLine(null)}`,
			);
		},
		TIMEOUT,
	);

	it.each([
		["TDD Evidence", (f) => f.note(4, retireLine())],
		[
			"Developer Context",
			(f) =>
				writeFileSync(
					f.path(4),
					readFileSync(f.path(4), "utf-8").replace(
						"approved s4.\n",
						`approved s4.\n${retireLine()}\n`,
					),
				),
		],
		["a Follow-up", (f) => f.note(4, `## Follow-up 1\n\n${retireLine()}`)],
	])(
		"an agent that writes it in %s authorizes nothing, approved again or not",
		(_name, write) => {
			const { f, check } = twoSlices({ change: A_GONE });
			write(f);
			const stays = () => {
				const r = check();
				expect(r.earlierProofs).toContainEqual(lost(KEEPS_A));
				expect(r.outcome).toBe("findings");
				expect(r.diagnostics).toContain(NOT_APPROVED(retireLine()));
			};
			stays();
			// The copy now holds the line too, in a section the developer is never asked about.
			recordApproval(f.path(4), ["s4"], f.dir);
			stays();
		},
		TIMEOUT,
	);

	it(
		"written in an evidence file it counts for nothing",
		() => {
			const { f, four, check } = twoSlices({ change: A_GONE });
			put(f.dir, "run.log", `at ${four.candidate}\n${retireLine()}\n`);
			const r = check({ evidence: ["run.log"] });
			expect(r.earlierProofs).toContainEqual(lost(KEEPS_A));
			expect(r.diagnostics).toContain(NOT_APPROVED(retireLine()));
		},
		TIMEOUT,
	);

	it.each([
		["a code fence", `\`\`\`text\n${retireLine()}\n\`\`\``],
		["an HTML comment", `<!--\n${retireLine()}\n-->`],
	])(
		"inside %s of the approved contract it is an example only",
		(_name, retires) => {
			const { check } = twoSlices({ change: A_GONE, retires });
			expect(check().earlierProofs).toContainEqual(lost(KEEPS_A));
		},
		TIMEOUT,
	);

	it(
		"in the frontmatter it counts for nothing",
		() => {
			const { check } = twoSlices({
				change: A_GONE,
				four: (f) =>
					f.approve(
						4,
						sliceText(4, OWN_LINE(4), {
							front: `last_updated_note: |\n  ${retireLine()}\n`,
						}),
					),
			});
			expect(check().earlierProofs).toContainEqual(lost(KEEPS_A));
		},
		TIMEOUT,
	);

	const named = sliceText(4, OWN_LINE(4), { intent: `\n${retireLine()}\n` });
	it.each([
		[
			"with no approval",
			(f) => f.write(4, named),
			"the slice contract has no approval",
		],
		[
			"added after the approval",
			(f) => {
				f.approve(4, sliceText(4, OWN_LINE(4)));
				f.write(4, named);
			},
			"the slice contract changed since it was approved",
		],
		[
			"approved, then the contract reopened",
			(f) => {
				f.approve(4, named);
				f.write(4, named.replace("does its part", "does more"));
			},
			"the slice contract changed since it was approved",
		],
	])(
		"%s it does not count",
		(_name, four, why) => {
			const { check } = twoSlices({ change: A_GONE, four });
			const r = check();
			expect(r.earlierProofs).toContainEqual(lost(KEEPS_A));
			expect(r.outcome).toBe("findings");
			expect(r.diagnostics).toContain(
				`retirement does not count (${why}): ${retireLine()}`,
			);
		},
		TIMEOUT,
	);

	const plain = sliceText(4, OWN_LINE(4));
	const forge = (f, copy) => {
		const text = readFileSync(copy, "utf-8").replace(
			"does its part.\n",
			`does its part.\n\n${retireLine()}\n`,
		);
		writeFileSync(copy, text);
		writeFileSync(f.path(4), text);
	};
	it.each([
		["a tampered copy", forge, /file_sha256 mismatch/],
		[
			"a tampered copy whose sidecar was removed",
			(f, copy) => {
				forge(f, copy);
				rmSync(copy.replace(/\.md$/, ".json"));
			},
			/approved copy does not match the content hash in its name/,
		],
		[
			"a sidecar that cannot be read",
			(_f, copy) => writeFileSync(copy.replace(/\.md$/, ".json"), "{"),
			/unreadable approval sidecar/,
		],
		[
			"two copies with no order",
			(f) => {
				f.approve(4, plain.replace("does its part", "does more"));
				const dir = join(f.dir, EVIDENCE, "04-s4");
				for (const name of readdirSync(dir))
					if (name.endsWith(".json")) rmSync(join(dir, name));
			},
			/cannot tell which approved copy is the latest/,
		],
	])(
		"%s makes the preflight broken",
		(_name, spoil, message) => {
			const { f, four, check } = twoSlices({
				change: A_GONE,
				four: (f) => spoil(f, f.approve(4, plain)),
			});
			expect(() => check()).toThrow(message);
			const res = spawnSync(
				process.execPath,
				[
					ODIN,
					"preflight",
					"--slice-file",
					f.path(4),
					"--base",
					four.base,
					"--candidate",
					four.candidate,
				],
				{ cwd: f.dir, encoding: "utf-8" },
			);
			expect(res.status).toBe(2);
			expect(JSON.parse(res.stdout)).toMatchObject({
				status: "broken",
				verdict: "broken",
			});
		},
		TIMEOUT,
	);

	it(
		"one that names another test is told, and the lost one stays lost",
		() => {
			const { check } = twoSlices({
				change: A_GONE,
				retires: retireLine("B1: keeps"),
			});
			const r = check();
			expect(r.earlierProofs).toContainEqual(lost(KEEPS_A));
			expect(r.diagnostics).toContain(
				`retirement names no test of an earlier slice: ${retireLine("B1: keeps")}`,
			);
		},
		TIMEOUT,
	);

	it(
		"the odin envelope of a rename and a retirement is uncertain and fits its schema",
		() => {
			const { f, four } = twoSlices({
				change: { [FILE]: jsFile(NEW_A) },
				retires: retireLine(KEEPS_B),
			});
			f.note(4, renameLine(NEW_A));
			const odin = (...args) => {
				const res = spawnSync(process.execPath, [ODIN, "preflight", ...args], {
					cwd: f.dir,
					encoding: "utf-8",
				});
				return { status: res.status, env: JSON.parse(res.stdout) };
			};
			const { status, env } = odin(
				"--slice-file",
				f.path(4),
				"--base",
				four.base,
				"--candidate",
				four.candidate,
			);
			expect(status).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(env.data.earlier_proofs.map((p) => [p.state, p.new_test])).toEqual(
				[
					["touched", NEW_A],
					["retired", undefined],
				],
			);
			expect(validate(env, odin("--schema").env)).toEqual([]);
		},
		TIMEOUT,
	);
});

const BY_ID =
	"- **Behavior B1**: a, in `tests/s2.test.mjs`.\n- **Behavior B2**: b.\n";

describe.each([
	["with Test lines", S2_LINES, NEW_A],
	["titled by behavior ID", BY_ID, "every a is kept"],
])(
	"after slice 4 renamed or retired a test of slice 2 %s",
	(_name, contract, title) => {
		const fifth = (f, change) => {
			f.approve(5, sliceText(5, OWN_LINE(5)));
			return f.preflight(5, f.build(5, { ...OWN(5), ...change }));
		};

		it(
			"slice 5 still guards the renamed test under its new title, and the other one",
			() => {
				const { f } = twoSlices({
					contract,
					change: { [FILE]: jsFile(title, KEEPS_B) },
				});
				f.note(4, renameLine(title));
				const r = fifth(f, {
					[FILE]: jsTest(title, 7) + jsTest(KEEPS_B, 2, "it.skip"),
				});
				expect(r.earlierProofs).toEqual([
					lost(KEEPS_B),
					expect.objectContaining({
						slice: "s2",
						test: title,
						state: "touched",
						acknowledged: false,
					}),
				]);
				expect(r.diagnostics).toContain(
					`earlier proof followed rename: s2 ${FILE} :: ${KEEPS_A} -> ${title}`,
				);
			},
			TIMEOUT,
		);

		it(
			"slice 5 deleting the file loses only what is still there",
			() => {
				const { f } = twoSlices({
					contract,
					change: A_GONE,
					retires: retireLine(),
				});
				expect(fifth(f, { [FILE]: null }).earlierProofs).toEqual([
					lost(KEEPS_B),
				]);
			},
			TIMEOUT,
		);

		it(
			"slice 2's own preflight run again through slice 4 reports neither, once 4 is accepted",
			() => {
				const { f, two, four } = twoSlices({
					contract,
					change: { [FILE]: jsFile(title) },
					retires: retireLine(KEEPS_B),
				});
				f.note(4, renameLine(title));
				const again = () =>
					f.preflight(2, { base: two.base, candidate: four.candidate });
				expect(again().findings).not.toEqual([]);
				f.accept(4, four.candidate);
				const r = again();
				expect(r.findings).toEqual([]);
				expect(r.diagnostics).toEqual(
					expect.arrayContaining([
						expect.stringContaining(
							`retired by the later slice ${SLICES}/04-s4.md`,
						),
					]),
				);
			},
			TIMEOUT,
		);
	},
);

describe("the preflight of slice 3 run again through slice 4", () => {
	it(
		"reads the rename and the retirement of slice 4 once it is accepted, not before",
		() => {
			const f = feature();
			f.approve(2, sliceText(2, S2_LINES));
			f.build(2, { [FILE]: jsFile(KEEPS_A, KEEPS_B) });
			f.approve(3, sliceText(3, OWN_LINE(3)));
			const three = f.build(3, OWN(3));
			f.approve(
				4,
				sliceText(4, OWN_LINE(4), { intent: `\n${retireLine(KEEPS_B)}\n` }),
			);
			const four = f.build(4, { ...OWN(4), [FILE]: jsFile(NEW_A) });
			f.note(4, renameLine(NEW_A));
			const again = () =>
				f.preflight(3, { base: three.base, candidate: four.candidate });
			expect(f.preflight(3, three).earlierProofs).toEqual([]);
			expect(again().earlierProofs).toEqual([lost(KEEPS_A), lost(KEEPS_B)]);
			f.accept(4, four.candidate);
			expect(again().earlierProofs).toEqual([
				expect.objectContaining({ state: "touched", new_test: NEW_A }),
				expect.objectContaining({ state: "retired", test: KEEPS_B }),
			]);
			// Slice 4's approval no longer holds: its retirement stops counting.
			f.write(
				4,
				readFileSync(f.path(4), "utf-8").replace("does its part", "does more"),
			);
			const reopened = again();
			expect(reopened.earlierProofs).toContainEqual(lost(KEEPS_B));
			expect(reopened.diagnostics).toContain(
				`retirements of the later slice ${SLICES}/04-s4.md do not count (the slice contract changed since it was approved)`,
			);
		},
		TIMEOUT,
	);

	it(
		"reads an ordinary Touches line of slice 4 too",
		() => {
			const f = feature();
			f.approve(2, sliceText(2, S2_LINES));
			f.build(2, { [FILE]: jsFile(KEEPS_A, KEEPS_B) });
			f.approve(3, sliceText(3, OWN_LINE(3)));
			const { base } = f.build(3, OWN(3));
			f.approve(4, sliceText(4, OWN_LINE(4)));
			const { candidate } = f.build(4, {
				...OWN(4),
				[FILE]: jsTest(KEEPS_A, 9) + jsTest(KEEPS_B, 2),
			});
			f.note(4, `- Touches s2: ${FILE} :: ${KEEPS_A} -- counts in nines`);
			expect(f.preflight(3, { base, candidate }).outcome).toBe("findings");
			f.accept(4, candidate);
			expect(f.preflight(3, { base, candidate }).outcome).toBe("partial");
		},
		TIMEOUT,
	);

	it(
		"slice 2's own test is found after slice 4 renamed its file and its title",
		() => {
			const { f, two, four } = twoSlices({
				files: { [FILE]: longTest(KEEPS_A) },
				contract: testLine("B1", KEEPS_A, FILE),
				run: (dir) => git(dir, "mv", FILE, "tests/moved.test.mjs"),
				change: { "tests/moved.test.mjs": longTest(NEW_A) },
			});
			f.note(4, renameLine(NEW_A));
			const again = () =>
				f.preflight(2, { base: two.base, candidate: four.candidate });
			expect(again().findings).toEqual([`missing-test-file: B1 ${FILE}`]);
			f.accept(4, four.candidate);
			const r = again();
			expect(r.findings).toEqual([]);
			expect(r.reprove.join("\n")).toContain(`tests/moved.test.mjs::${NEW_A}`);
		},
		TIMEOUT,
	);
});

describe("a fix round of slice 4", () => {
	const FIX = `\n#### Test Contract: fix1\n\n${testLine("F1", "F1: fixed", "tests/fix.test.mjs")}`;
	const fixRound = (retires, inFix) => {
		const { f } = twoSlices({ retires });
		writeFileSync(
			f.path(4),
			readFileSync(f.path(4), "utf-8").replace(
				"approved s4.\n",
				`approved s4.\n${FIX}${inFix}\n`,
			),
		);
		const range = f.build(4, {
			"tests/fix.test.mjs": jsFile("F1: fixed"),
			[FILE]: jsFile(NEW_A),
		});
		f.note(4, renameLine(NEW_A));
		return f.preflight(4, range, { slice: "fix1" });
	};

	it(
		"reads retirements from the owning slice's approved contract, never from its own",
		() => {
			const own = fixRound("", retireLine(KEEPS_B));
			expect(own.earlierProofs).toEqual([
				expect.objectContaining({ state: "touched", new_test: NEW_A }),
				lost(KEEPS_B),
			]);
			expect(own.diagnostics).toContain(NOT_APPROVED(retireLine(KEEPS_B)));
			expect(fixRound(retireLine(KEEPS_B), "").outcome).toBe("partial");
		},
		TIMEOUT,
	);
});
