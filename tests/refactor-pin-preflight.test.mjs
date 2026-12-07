// tests/refactor-pin-preflight.test.mjs — `odin preflight` on refactor pins (A3):
// `Expected red: none — refactor pin` behaviors are never in `data.reprove` (red-only);
// they get `data.reprove_pin` (`--expect green` re-proof calls at the base) and
// `data.rerun_pin` (plain green runs at the candidate), printed by the helper as
// `reprove-pin:` and `rerun-pin:` lines. A refactor pin lost at the candidate (its file
// deleted, its title gone, or skipped) is a `refactor-pin-lost:` finding, and a slice of
// refactor pins only that changes no non-test source gets a diagnostic. Each behavior is
// judged by its own kind, so a mixed slice is fine. Real temp repositories throughout.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	cleanup,
	commitAll,
	drop,
	newRepo,
	put,
	HELPER as REPROVE,
	ROOT,
} from "./fixtures/reprove-red-harness.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

afterEach(cleanup);

const TIMEOUT = scaled(120_000);
const PREFLIGHT = join(ROOT, "skills/_shared/slice-preflight.mjs");
const SLICE = ".odin/artifacts/features/a/slices/01-s1.md";
const PIN_TITLE = "B1: parses a line";
const PIN_FILE = "tests/parse.test.mjs";
const PIN_ID = `${PIN_FILE}::${PIN_TITLE}`;

// The stand-in for vitest at node_modules/vitest/vitest.mjs: every test file it is
// given passes with the pin's title, so a re-proof at the base reads `passed`.
const PASSING_VITEST = `import { writeFileSync } from "node:fs";
const args = process.argv.slice(2);
const out = args.find((a) => a.startsWith("--outputFile=")).slice(13);
const files = args.filter((a) => a.endsWith(".test.mjs"));
const cases = files.map((f) => '<testcase classname="' + f + '" name=${JSON.stringify(PIN_TITLE)}/>');
writeFileSync(out, "<testsuites><testsuite>" + cases.join("") + "</testsuite></testsuites>");
`;

const PIN_TEST = `it(${JSON.stringify(PIN_TITLE)}, () => {});\n`;

/** A base with `src/parse.mjs` and the pin's test, vitest's stand-in installed (ignored),
    then the candidate: `change(repo)` applied and committed. */
const slice = (change) => {
	const repo = newRepo();
	put(repo, ".gitignore", "node_modules/\n");
	put(repo, "package.json", "{}\n");
	put(repo, "src/parse.mjs", "export const parse = (l) => l.split(',');\n");
	put(repo, PIN_FILE, PIN_TEST);
	const base = commitAll(repo, "base");
	const vitest = join(repo, "node_modules/vitest/vitest.mjs");
	mkdirSync(dirname(vitest), { recursive: true });
	writeFileSync(vitest, PASSING_VITEST);
	change(repo);
	return { repo, base, candidate: commitAll(repo, "candidate") };
};

const refactor = (repo) =>
	put(
		repo,
		"src/parse.mjs",
		"export const parse = (l) => [...l.split(',')];\n",
	);

/** A slice file whose Test Contract holds `behaviors` (markdown lines). */
const contract = (repo, behaviors) =>
	put(repo, SLICE, `### Test Contract: s1\n\n${behaviors.join("\n")}\n`);

const PIN_BEHAVIOR = [
	"- **Behavior B1**: Parsing is unchanged.",
	`  - Test: \`${PIN_TITLE}\` -> \`${PIN_FILE}\``,
	"  - Expected red: none — refactor pin",
];

const preflightOf = ({ repo, base, candidate }) => {
	const res = runOdin(
		[
			"preflight",
			"--slice-file",
			SLICE,
			"--base",
			base,
			"--candidate",
			candidate,
		],
		repo,
	);
	const env = res.json();
	expect(validate(env, runOdin(["preflight", "--schema"]).json())).toEqual([]);
	return { status: res.status, env, data: env.data };
};

const cliOf = ({ repo, base, candidate }) =>
	spawnSync(
		process.execPath,
		[
			PREFLIGHT,
			"--artifact",
			SLICE,
			"--slice",
			"s1",
			"--base",
			base,
			"--candidate",
			candidate,
		],
		{ cwd: repo, encoding: "utf-8" },
	);

/** A shell-like split of a call line, as a POSIX shell reads it. */
const shellWords = (line) =>
	[...line.matchAll(/(?:'[^']*'|\\.|[^\s'\\])+/g)].map(([word]) =>
		word.replace(/'([^']*)'|\\(.)/g, (_, quoted, escaped) => quoted ?? escaped),
	);

describe("A3: odin preflight on refactor pins", () => {
	it(
		"a mixed slice: the red test is re-proved red, the refactor pin green, each by its own kind",
		() => {
			const s = slice((repo) => {
				refactor(repo);
				put(repo, "tests/new.test.mjs", 'it("B2: trims", () => {});\n');
			});
			contract(s.repo, [
				...PIN_BEHAVIOR,
				"- **Behavior B2**: It trims.",
				"  - Test: `B2: trims` -> `tests/new.test.mjs`",
			]);
			const { status, env, data } = preflightOf(s);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(data.findings).toEqual([]);
			expect(data.reprove).toHaveLength(1);
			expect(data.reprove[0]).toContain(
				"--test 'tests/new.test.mjs::B2: trims'",
			);
			expect(data.reprove.join("\n")).not.toContain(PIN_TITLE);
			expect(data.reprove_pin).toEqual([
				`--expect green --commit ${s.candidate} --base ${s.base} --test '${PIN_ID}' --link node_modules -- node node_modules/vitest/vitest.mjs run --reporter=junit --outputFile={report} {tests}`,
			]);
			expect(data.rerun_pin).toEqual([
				"vitest run tests/parse.test.mjs -t 'B1: parses a line'",
			]);
			const lines = cliOf(s).stdout.split("\n");
			expect(lines).toContain(`reprove-pin: ${data.reprove_pin[0]}`);
			expect(lines).toContain(`rerun-pin: ${data.rerun_pin[0]}`);
			expect(lines.filter((l) => l.startsWith("reprove: "))).toEqual([
				`reprove: ${data.reprove[0]}`,
			]);
		},
		TIMEOUT,
	);

	it(
		"a reprove_pin line runs unchanged under odin reprove-red and holds the pin",
		() => {
			const s = slice(refactor);
			contract(s.repo, PIN_BEHAVIOR);
			const { data } = preflightOf(s);
			const res = runOdin(
				["reprove-red", ...shellWords(data.reprove_pin[0])],
				s.repo,
			);
			const env = res.json();
			expect(res.status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.data.tests).toEqual([
				{ id: PIN_ID, bucket: "passed", reason: null },
			]);
			const text = spawnSync(
				process.execPath,
				[REPROVE, ...shellWords(data.reprove_pin[0])],
				{
					cwd: s.repo,
					encoding: "utf-8",
				},
			).stdout;
			expect(text).toContain(`pin: acceptable: ${PIN_ID} passed at base\n`);
		},
		TIMEOUT,
	);

	it(
		"a refactor pin whose test the slice adds or changes is fine, never an untouched file",
		() => {
			const s = slice((repo) => {
				refactor(repo);
				put(repo, PIN_FILE, `${PIN_TEST}it("B1: keeps quotes", () => {});\n`);
			});
			contract(s.repo, [
				"- **Behavior B1**: Parsing is unchanged.",
				`  - Test: \`${PIN_TITLE}\` and \`B1: keeps quotes\` -> \`${PIN_FILE}\`; \`${PIN_FILE}\``,
				"  - Expected red: none -- refactor pin",
			]);
			const { status, data } = preflightOf(s);
			expect(status).toBe(0);
			expect(data.findings).toEqual([]);
			expect(data.reprove).toEqual([]);
			expect(data.reprove_pin.map((l) => l.split(" -- ")[0])).toEqual([
				`--expect green --commit ${s.candidate} --base ${s.base} --test '${PIN_ID}' --link node_modules`,
				`--expect green --commit ${s.candidate} --base ${s.base} --test '${PIN_FILE}::B1: keeps quotes' --link node_modules`,
				`--expect green --commit ${s.candidate} --base ${s.base} --language other --link node_modules`,
			]);
			expect(data.rerun_pin).toContain(`vitest run ${PIN_FILE}`);
		},
		TIMEOUT,
	);

	it(
		"a whole-file refactor pin the slice never touched is no finding, but says it names no title",
		() => {
			const s = slice(refactor);
			contract(s.repo, [
				"- **Behavior B1**: Parsing is unchanged.",
				`  - Test: \`${PIN_FILE}\`, every test in it.`,
				"  - Expected red: none — refactor pin",
			]);
			const { status, env, data } = preflightOf(s);
			expect(status).toBe(0);
			expect(data.findings).toEqual([]);
			expect(env.diagnostics).toContain(
				`refactor pin B1 ${PIN_FILE} names no test title: its reprove-pin line runs the tests the slice changed, not this file; name its tests`,
			);
		},
		TIMEOUT,
	);

	it.each([
		[
			"deleted",
			(repo) => drop(repo, PIN_FILE),
			`${PIN_FILE} (file missing at candidate)`,
		],
		[
			"its title gone",
			(repo) => put(repo, PIN_FILE, 'it("B1: parses", () => {});\n'),
			`${PIN_FILE} :: ${PIN_TITLE} (title missing at candidate)`,
		],
		[
			"commented out",
			(repo) => put(repo, PIN_FILE, `// ${PIN_TEST}`),
			`${PIN_FILE} :: ${PIN_TITLE} (title missing at candidate)`,
		],
		[
			"skipped",
			(repo) => put(repo, PIN_FILE, PIN_TEST.replace("it(", "it.skip(")),
			`${PIN_FILE} :: ${PIN_TITLE} (skipped at candidate)`,
		],
		[
			"gated",
			(repo) =>
				put(
					repo,
					PIN_FILE,
					PIN_TEST.replace("it(", "it.skipIf(process.env.CI)("),
				),
			`${PIN_FILE} :: ${PIN_TITLE} (skipped at candidate)`,
		],
	])(
		"a refactor pin %s at the candidate is refactor-pin-lost, changes-required",
		(_name, lose, what) => {
			const s = slice((repo) => {
				refactor(repo);
				lose(repo);
			});
			contract(s.repo, PIN_BEHAVIOR);
			const { status, env, data } = preflightOf(s);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data.findings).toEqual([`refactor-pin-lost: B1 ${what}`]);
		},
		TIMEOUT,
	);

	it.each([
		[
			"skipped",
			PIN_TEST.replace("it(", "it.skip("),
			`${PIN_FILE} :: ${PIN_TITLE} (skipped at candidate)`,
		],
		[
			"commented out",
			`// ${PIN_TEST}`,
			`${PIN_FILE} :: ${PIN_TITLE} (title missing at candidate)`,
		],
	])(
		"a refactor pin found by its ID (no Test line) %s at the candidate is refactor-pin-lost",
		(_name, text, what) => {
			const s = slice((repo) => {
				refactor(repo);
				put(repo, PIN_FILE, text);
			});
			contract(s.repo, [
				"- **Behavior B1**: Parsing is unchanged.",
				"  - Expected red: none — refactor pin",
			]);
			const { status, data } = preflightOf(s);
			expect(status).toBe(1);
			expect(data.findings).toEqual([`refactor-pin-lost: B1 ${what}`]);
		},
		TIMEOUT,
	);

	it(
		"a refactor pin with no Test line and no test found by its ID stays no-test-line",
		() => {
			const s = slice(refactor);
			contract(s.repo, [
				"- **Behavior B1**: Parsing is unchanged.",
				"  - Expected red: none — refactor pin",
			]);
			expect(preflightOf(s).data.findings).toEqual(["no-test-line: B1"]);
		},
		TIMEOUT,
	);

	it(
		"a nested Python refactor pin named by its bare function and file name is held, not lost",
		() => {
			const repo = newRepo();
			put(repo, "src/cart.py", "def total(xs):\n    return sum(xs)\n");
			put(
				repo,
				"tests/test_cart.py",
				"class TestCart:\n    def test_total(self):\n        assert True\n",
			);
			const base = commitAll(repo, "base");
			put(repo, "src/cart.py", "def total(xs):\n    return sum(list(xs))\n");
			const candidate = commitAll(repo, "candidate");
			contract(repo, [
				"- **Behavior B1**: The total is unchanged.",
				"  - Test: `test_total` in `test_cart.py`",
				"  - Expected red: none — refactor pin",
			]);
			const { data } = preflightOf({ repo, base, candidate });
			expect(data.findings).toEqual([]);
			expect(data.rerun_pin).toEqual([
				"pytest tests/test_cart.py::TestCart::test_total",
			]);
		},
		TIMEOUT,
	);

	it(
		"a slice of refactor pins only that changes no non-test source says so",
		() => {
			const lazy = slice((repo) => put(repo, "tests/other.test.mjs", "// x\n"));
			contract(lazy.repo, PIN_BEHAVIOR);
			const { env } = preflightOf(lazy);
			expect(env.diagnostics).toContainEqual(
				expect.stringMatching(/^a pin-first slice with no refactor: /),
			);

			const real = slice(refactor);
			contract(real.repo, PIN_BEHAVIOR);
			expect(preflightOf(real).env.diagnostics).not.toContainEqual(
				expect.stringMatching(/^a pin-first slice with no refactor/),
			);

			const mixed = slice((repo) =>
				put(repo, "tests/new.test.mjs", 'it("B2: trims", () => {});\n'),
			);
			contract(mixed.repo, [
				...PIN_BEHAVIOR,
				"- **Behavior B2**: It trims.",
				"  - Test: `B2: trims` -> `tests/new.test.mjs`",
			]);
			expect(preflightOf(mixed).env.diagnostics).not.toContainEqual(
				expect.stringMatching(/^a pin-first slice with no refactor/),
			);
		},
		TIMEOUT,
	);

	it(
		"a plain pin keeps out of both reprove and reprove_pin",
		() => {
			const s = slice(refactor);
			contract(s.repo, [
				"- **Behavior B1**: Parsing is unchanged.",
				`  - Test: \`${PIN_TITLE}\` -> \`${PIN_FILE}\``,
				"  - Expected red: none — pin",
			]);
			const { data } = preflightOf(s);
			expect(data.reprove).toEqual([]);
			expect(data.reprove_pin).toEqual([]);
			expect(data.rerun_pin).toEqual([]);
		},
		TIMEOUT,
	);
});
