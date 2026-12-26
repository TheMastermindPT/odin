// tests/group-proofs.test.mjs: the red proofs of one JavaScript test file in one call.
// `odin preflight` and `odin next` print that call (skills/_shared/reprove-groups.mjs);
// each test keeps a result of its own, and what `odin proof show`, `odin next` and `odin
// accept` say of it is what they say after one call for each test. A pytest test always
// has a call of its own.

import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { shellLine, shellWords } from "../skills/_shared/shell-word.mjs";
import { linkVitest } from "./fixtures/zoo/node-runners.mjs";
import {
	approved,
	next,
	odin,
	perform,
	preflightOf,
	S1,
	withRunner,
	writtenSlice,
	writtenWorld,
} from "./helpers/next-fixtures.mjs";
import { records } from "./helpers/proof-fixtures.mjs";
import { itReal } from "./helpers/real-ast-grep.ts";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(300_000);
const { temp, clean } = temps("odin-group-proofs-");
afterEach(clean);

const FILE = "tests/a.test.mjs";

const commitAll = (dir, message) => {
	git(dir, "add", "-A");
	git(dir, "commit", "-q", "-m", message);
	return git(dir, "rev-parse", "HEAD");
};

const testLine = (title, file = FILE) => `Test: \`${title}\` in \`${file}\``;

const testsIn = (line) =>
	shellWords(line).flatMap((word, at, words) =>
		words[at - 1] === "--test" ? [word] : [],
	);

/** The words of `line` with `test` as its only named test. */
const aloneIn = (line, test) => {
	const words = shellWords(line);
	const at = words.indexOf("--test");
	const rest = words.filter(
		(word, i) => i < at || (word !== "--test" && words[i - 1] !== "--test"),
	);
	return shellLine(rest.toSpliced(at, 0, "--test", test));
};

const preflight = (w) => odin(w.dir, shellWords(preflightOf(w)).slice(1));
const reprove = (w, line) => perform(w.dir, `odin reprove-red ${line}`);

// One test of each kind a proof can end as, in one file.
const TITLES = [
	`B1: it's "one" [a] (b) é`,
	"B2: passes on the base",
	"B3: fails on the commit",
	"B4: is skipped on the commit",
	"B5: %s is known",
];
const table = (rows) =>
	`it.each(${JSON.stringify(rows)})("B5: %s is known", (n) => { expect(known).toContain(n); });\n`;
const HEAD = `import { expect, it } from "vitest";\nimport { done, known } from "../src/a.mjs";\n`;
const MIXED = [
	HEAD,
	`it(${JSON.stringify(TITLES[0])}, () => { expect(done).toBe(true); });\n`,
	`it("B2: passes on the base", () => { expect(1).toBe(1); });\n`,
	`it("B3: fails on the commit", () => { expect(done).toBe("never"); });\n`,
	`it("B4: is skipped on the commit", ({ skip }) => { skip(done); expect(done).toBe(true); });\n`,
	table(["old", "new"]),
].join("");

/** A slice with those five tests, run by the real Vitest. */
const mixedWorld = () => {
	const w = writtenWorld(
		temp(),
		TITLES.map((title) => [testLine(title)]),
	);
	put(w.dir, "package.json", '{ "name": "app", "type": "module" }\n');
	put(
		w.dir,
		"src/a.mjs",
		'export const done = false;\nexport const known = ["old"];\n',
	);
	put(w.dir, FILE, `${HEAD}${table(["old"])}`);
	linkVitest({ dir: w.dir, put: (path, text) => put(w.dir, path, text) });
	const X = commitAll(w.dir, "base");
	put(
		w.dir,
		"src/a.mjs",
		'export const done = true;\nexport const known = ["old", "new"];\n',
	);
	put(w.dir, FILE, MIXED);
	return { ...w, X, Y: commitAll(w.dir, "slice") };
};

const TWO = ["B1: adds", "B2: subtracts"];

/** A slice whose two tests (`bodies`) import `tests/help.mjs`, which holds `before` on the
    base (null: it is not there) and `after` on the commit. */
const helperWorld = ({ before, after, bodies }) => {
	const w = writtenWorld(
		temp(),
		TWO.map((title) => [testLine(title)]),
	);
	put(w.dir, "package.json", '{ "name": "app", "type": "module" }\n');
	put(w.dir, "src/a.mjs", "export const done = false;\n");
	if (before !== null) put(w.dir, "tests/help.mjs", before);
	linkVitest({ dir: w.dir, put: (path, text) => put(w.dir, path, text) });
	const X = commitAll(w.dir, "base");
	put(w.dir, "src/a.mjs", "export const done = true;\n");
	put(w.dir, "tests/help.mjs", after);
	put(
		w.dir,
		FILE,
		[
			'import { expect, it } from "vitest";\n',
			'import { done } from "../src/a.mjs";\n',
			'import { level } from "./help.mjs";\n',
			...TWO.map((title, i) => `it("${title}", ${bodies[i]});\n`),
		].join(""),
	);
	return { ...w, X, Y: commitAll(w.dir, "slice") };
};

/** What the record holds of each test, by its id. */
const factsOf = (dir) =>
	Object.fromEntries(
		records(dir)
			.filter(({ kind }) => kind !== "preflight")
			.flatMap(({ tests, support_notes: notes = [] }) =>
				tests.map(({ id, ...facts }) => [id, { ...facts, notes }]),
			),
	);

/** What the readers of the record in `w` say. */
const readersOf = (w) => {
	const rows = odin(w.dir, ["proof", "show"]).envelope;
	const step = next(w.dir).envelope;
	const accept = odin(w.dir, ["accept", S1, "--commit", w.Y, "--check"]);
	return {
		rows: (rows.data?.rows ?? rows.diagnostics).map(
			({ at: _at, ...row }) => row,
		),
		step: step.data,
		next: step.next,
		accept: [accept.exitCode, accept.envelope.data],
	};
};

describe("one call for the tests of one JavaScript file", () => {
	itReal(
		"makes two runs for five tests, and each reader sees what single calls show",
		() => {
			const w = mixedWorld();
			const { envelope } = preflight(w);
			const [line, ...more] = envelope.data.reprove;
			expect(more).toEqual([]);
			const ids = TITLES.map((title) => `${FILE}::${title}`);
			expect(testsIn(line)).toEqual(ids);
			const proof = join(w.dir, ".git", "odin", "proof");
			const before = `${temp()}/proof`;
			cpSync(proof, before, { recursive: true });

			const ran = reprove(w, line).envelope;
			const together = { facts: factsOf(w.dir), said: readersOf(w) };
			expect(ran.verdict).toBe("changes-required");
			expect(records(w.dir).filter((r) => r.kind === "red")).toHaveLength(1);
			expect(
				ran.data.tests.map(({ bucket, green }) => [bucket, green]),
			).toEqual([
				["failed", "green"],
				["passed", null],
				["failed", "fails"],
				["failed", "untold"],
				["mixed", "green"],
			]);

			// The same record, made by one call for each test.
			cpSync(before, proof, { recursive: true, force: true });
			expect(factsOf(w.dir)).toEqual({});
			const runners = ids.map(
				(id) => reprove(w, aloneIn(line, id)).envelope.data.runner,
			);
			expect(together).toEqual({ facts: factsOf(w.dir), said: readersOf(w) });
			// The run is the very same one, so its time limit fits the group too.
			const noReport = (words) =>
				words.map((word) => word.replace(/=.*\.report$/, "="));
			for (const runner of runners)
				expect(noReport(runner)).toEqual(noReport(ran.data.runner));
		},
		TIMEOUT,
	);

	itReal(
		"takes --support for the whole line when the file imports a new helper",
		() => {
			const w = helperWorld({
				before: null,
				after: "export const level = 2;\n",
				bodies: TWO.map(
					() => "() => { expect(level).toBe(2); expect(done).toBe(true); }",
				),
			});
			const [line, ...more] = preflight(w).envelope.data.reprove;
			expect(more).toEqual([]);
			const without = reprove(w, line).envelope;
			expect(without.data.tests.map((t) => t.bucket)).toEqual([
				"failed-to-load",
				"failed-to-load",
			]);
			const all = reprove(w, `--support tests/help.mjs ${line}`).envelope;
			expect(all.verdict, all.summary).toBe("acceptable");
			expect(all.data.support_overlaid).toEqual(["tests/help.mjs"]);
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	itReal(
		"is split when an option one test needs would spoil another",
		() => {
			// B1 is skipped with the old helper; B2 is red only because of it.
			const w = helperWorld({
				before: "export const level = 1;\n",
				after: "export const level = 2;\n",
				bodies: [
					"({ skip }) => { skip(level < 2); expect(done).toBe(true); }",
					"() => { expect(level).toBe(2); }",
				],
			});
			const [line] = preflight(w).envelope.data.reprove;
			const [first, second] = testsIn(line);
			const support = "--support tests/help.mjs";
			const buckets = (words) =>
				reprove(w, words).envelope.data.tests.map((t) => t.bucket);
			expect(buckets(line)).toEqual(["skipped", "failed"]);
			expect(buckets(`${support} ${line}`)).toEqual(["failed", "passed"]);

			reprove(w, `${support} ${aloneIn(line, first)}`);
			reprove(w, aloneIn(line, second));
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	itReal(
		"a call that is not clean names the tests it did not prove, the first five of them",
		() => {
			const w = mixedWorld();
			const [line] = preflight(w).envelope.data.reprove;
			const ids = testsIn(line);
			const mixed = reprove(w, line).envelope;
			const named = `3 of 5 tests not proven: ${ids.slice(1, 4).join("; ")}`;
			expect(mixed.summary.endsWith(named), mixed.summary).toBe(true);
			expect(mixed.next).toContain(named);
			expect(reprove(w, aloneIn(line, ids[1])).envelope.summary).not.toContain(
				"not proven",
			);
			const wrong = Array.from({ length: 7 }, (_, i) => `${FILE}::no ${i}`);
			const many = shellWords(line);
			many.splice(
				many.indexOf("--test"),
				0,
				...wrong.flatMap((id) => ["--test", id]),
			);
			expect(reprove(w, shellLine(many)).envelope.summary).toContain(
				`10 of 12 tests not proven: ${wrong.slice(0, 5).join("; ")} and 5 more`,
			);
		},
		TIMEOUT,
	);
});

// Vitest's stand-in: it starts and never ends.
const HANGS = "setInterval(() => {}, 1000);\n";
// It ends at once and leaves no report.
const CRASHES = "process.exit(3);\n";

/** A slice whose two tests are red on the base and pass on the commit, by the stand-in of
    withRunner. */
const twoWorld = () => {
	const w = writtenWorld(
		temp(),
		TWO.map((title) => [testLine(title)]),
	);
	withRunner(w.dir);
	put(w.dir, "src/a.mjs", "export const a = 1;\n");
	put(w.dir, FILE, TWO.map((t) => `it("${t}", () => {});\n`).join(""));
	return { ...w, Y: commitAll(w.dir, "slice") };
};

describe("a group whose run is broken", () => {
	it.each([
		["is over its time limit", HANGS],
		["crashes", CRASHES],
	])(
		"%s: none of its tests is red or passed, and the same line proves them later",
		(_, runner) => {
			const w = twoWorld();
			const [line] = preflight(w).envelope.data.reprove;
			expect(testsIn(line)).toHaveLength(2);
			const exe = join(w.dir, "node_modules/vitest/vitest.mjs");
			const good = readFileSync(exe, "utf-8");
			writeFileSync(exe, runner);
			const broken = reprove(w, `--timeout 2 ${line}`);
			expect(broken.exitCode).toBe(2);
			const facts = Object.values(factsOf(w.dir));
			expect(facts.map(({ bucket, two_sided }) => [bucket, two_sided])).toEqual(
				[
					[null, null],
					[null, null],
				],
			);
			expect(next(w.dir).envelope.data.state).toBe("gate-broken");
			const owed = odin(w.dir, ["accept", S1, "--commit", w.Y, "--check"]);
			expect(owed.envelope.data.decision).toBe("refused");
			expect(owed.envelope.data.owed).toHaveLength(2);

			writeFileSync(exe, good);
			expect(reprove(w, line).envelope.verdict).toBe("acceptable");
			const now = odin(w.dir, ["accept", S1, "--commit", w.Y, "--check"]);
			expect(now.envelope.data.decision).toBe("ready");
		},
		TIMEOUT,
	);
});

describe("odin next", () => {
	it(
		"names one call for all the proofs of a file that are still owed",
		() => {
			const w = twoWorld();
			const [line] = preflight(w).envelope.data.reprove;
			const [first, second] = testsIn(line);
			const { envelope } = next(w.dir);
			expect(envelope.next).toMatch(/^odin reprove-red --slice-file /);
			expect(testsIn(envelope.next)).toEqual([first, second]);
			expect(envelope.data.gate.evidence).toHaveLength(2);

			reprove(w, aloneIn(line, first));
			expect(testsIn(next(w.dir).envelope.next)).toEqual([second]);
			perform(w.dir, next(w.dir).envelope.next);
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	itReal(
		"asks for the green run of every pin in a file ast-grep cannot read, also when one call names them",
		() => {
			const w = twoWorld();
			const pins = TWO.map((title) => [
				testLine(title),
				"Expected red: none - pin",
			]);
			approved(w.dir, S1, writtenSlice(pins), ["parse-v1"]);
			put(
				w.dir,
				FILE,
				`${TWO.map((t) => `it("${t}", () => {});\n`).join("")}const = ;\n`,
			);
			const at = { ...w, Y: commitAll(w.dir, "unread") };
			const { data } = preflight(at).envelope;
			expect(data.reprove).toEqual([]);
			expect(data.reprove_pin.map(testsIn)).toEqual([
				TWO.map((title) => `${FILE}::${title}`),
			]);
			expect(records(w.dir).at(-1).preflight.unread).toEqual(
				TWO.map((title) => `${FILE}::${title}`),
			);
		},
		TIMEOUT,
	);
});

describe("odin preflight", () => {
	it(
		"groups by file and by the base of the expected red, and keeps each pytest test alone",
		() => {
			const made = writtenWorld(temp(), [[testLine("B1: a")]]);
			put(made.dir, "README.md", "later\n");
			const older = made.X;
			const w = { ...made, X: commitAll(made.dir, "later") };
			const written = [
				[testLine("B1: a")],
				[testLine("B2: b")],
				[testLine("B3: c", "tests/b.test.mjs")],
				[testLine("test_b4_d", "tests/test_x.py")],
				[testLine("test_b5_e", "tests/test_x.py")],
				[testLine("B6: f"), `Expected red: it fails at \`${older}\``],
			];
			put(w.dir, S1, writtenSlice(written));
			withRunner(w.dir);
			put(
				w.dir,
				FILE,
				["B1: a", "B2: b", "B6: f"]
					.map((t) => `it("${t}", () => {});\n`)
					.join(""),
			);
			put(w.dir, "tests/b.test.mjs", 'it("B3: c", () => {});\n');
			put(
				w.dir,
				"tests/test_x.py",
				"def test_b4_d():\n    pass\n\n\ndef test_b5_e():\n    pass\n",
			);
			const at = { ...w, Y: commitAll(w.dir, "slice") };
			const { reprove: lines } = preflight(at).envelope.data;
			expect(lines.map(testsIn)).toEqual([
				[`${FILE}::B1: a`, `${FILE}::B2: b`],
				["tests/b.test.mjs::B3: c"],
				["tests/test_x.py::test_b4_d"],
				["tests/test_x.py::test_b5_e"],
				[`${FILE}::B6: f`],
			]);
			expect(lines.at(-1)).toContain(`--base ${older} `);
		},
		TIMEOUT,
	);
});
