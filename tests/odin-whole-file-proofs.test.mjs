// tests/odin-whole-file-proofs.test.mjs: a re-proof that names no test counts only for the
// call of the plan it answers (src/whole-run.ts). A slice with whole-file tests in Python
// and in JavaScript owes both runs, and so do tests of two runners and two red bases. The
// Python lines are written as proof-log.ts writes them: no pytest is needed here; the
// JavaScript run is a real `odin reprove-red` with the vitest stand-in.

import { afterEach, describe, expect, it } from "vitest";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import { answers, wholeRunOf } from "../src/whole-run.ts";
import {
	approved,
	commit,
	next,
	odin,
	perform,
	preflightAt,
	proofLine,
	S1,
	withRunner,
	writtenSlice,
	writtenWorld,
} from "./helpers/next-fixtures.mjs";
import { records, SIDE } from "./helpers/proof-fixtures.mjs";
import { git, put, temps } from "./helpers/status.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
const { temp, clean } = temps("odin-whole-file-");
afterEach(clean);

const PY = "tests/test_a.py";
const JS = "tests/b.test.mjs";

/** The contract lines of whole-file tests: each one's path, and the base of its red. */
const linesOf = (tests) =>
	tests.map(({ path, red }) => [
		`Test: \`${path}\``,
		...(red ? [`Expected red: at ${red}`] : []),
	]);

/** s1 of alpha with whole-file tests `tests`, built in one commit on feat/s1, with both
    runners in place; `X` the base, `Y` the head. */
const built = (tests) => {
	const w = writtenWorld(temp(), linesOf(tests));
	withRunner(w.dir);
	for (const { path } of tests)
		put(
			w.dir,
			path,
			path.endsWith(".py") ? "def test_a():\n    pass\n" : "//\n",
		);
	const Y = commit(w.dir, "src/a.mjs", "export const a = 1;\n", "s1");
	return { ...w, Y };
};

const mixed = () => {
	const w = built([{ path: PY }, { path: JS }]);
	preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
	return w;
};

/** A line of a run with no named test; `whole` as proof-log.ts keeps it. */
const wholeAt = (w, whole, fields = {}) =>
	proofLine(w.dir, { base: w.X, commit: w.Y, whole, ...fields });

const PYTHON = { language: "python", runner: ". python -m pytest" };

const languageOf = (line) => {
	const words = shellWords(line);
	return words[words.indexOf("--language") + 1];
};

const check = (w) => odin(w.dir, ["accept", "--check", S1, "--commit", w.Y]);

describe("whole-file tests in Python and JavaScript", () => {
	it(
		"the proven Python run leaves the JavaScript run owed, and that run settles it",
		() => {
			const w = mixed();
			wholeAt(w, PYTHON);
			const owed = next(w.dir).envelope;
			expect(owed.data.state).toBe("red-owed");
			expect(languageOf(owed.next)).toBe("other");
			const refused = check(w);
			expect(refused.exitCode).toBe(1);
			expect(refused.envelope.data.owed.map((o) => o.run)).toEqual([owed.next]);

			expect(perform(w.dir, owed.next).envelope.verdict).toBe("acceptable");
			expect(
				records(w.dir).filter((r) => r.whole?.language === "other"),
			).toHaveLength(1);
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
			expect(check(w).envelope.data.decision).toBe("ready");
		},
		TIMEOUT,
	);

	it(
		"the proven JavaScript run leaves the Python run owed",
		() => {
			const w = mixed();
			wholeAt(w, { language: "other", runner: ". node vitest" });
			const owed = next(w.dir).envelope;
			expect(owed.data.state).toBe("red-owed");
			expect(languageOf(owed.next)).toBe("python");
		},
		TIMEOUT,
	);

	it(
		"a broken Python run is not told of the JavaScript one",
		() => {
			const w = mixed();
			wholeAt(w, { language: "other", runner: ". node vitest" });
			wholeAt(w, PYTHON, { verdict: "broken", summary: "no pytest" });
			const { owed } = check(w).envelope.data;
			expect(owed.map((o) => o.what)).toEqual([
				expect.stringContaining("B1: red broken (no pytest)"),
			]);
		},
		TIMEOUT,
	);

	it(
		"the same base written short and long is one base: the silent line proves neither",
		() => {
			const w = built([{ path: PY }, { path: JS }]);
			approved(
				w.dir,
				S1,
				writtenSlice(
					linesOf([{ path: PY, red: w.X.slice(0, 8) }, { path: JS }]),
				),
				["parse-v1"],
			);
			preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
			wholeAt(w, undefined);
			expect(check(w).envelope.data.owed).toHaveLength(2);
		},
		TIMEOUT,
	);

	it(
		"a line that does not say what it ran proves neither, and is told",
		() => {
			const w = mixed();
			wholeAt(w, undefined);
			const { envelope } = check(w);
			expect(envelope.data.owed.map((o) => languageOf(o.run))).toEqual([
				"python",
				"other",
			]);
			expect(envelope.diagnostics.join("\n")).toContain(
				"does not say which tests it ran",
			);
		},
		TIMEOUT,
	);
});

describe("a whole file no known runner can run", () => {
	it(
		"is a call of its own with no runner, that the Vitest run beside it does not answer",
		() => {
			const w = built([{ path: JS }, { path: "pkg/foo_test.go" }]);
			preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
			const first = next(w.dir).envelope;
			expect(first.next).toContain("node_modules/vitest/vitest.mjs");
			perform(w.dir, first.next);
			const { envelope } = next(w.dir);
			expect(envelope.data.state).toBe("red-owed");
			expect(envelope.next).toBe(`/odin:implement ${S1}`);
			wholeAt(w, { language: "other", runner: ". go test ./..." });
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);

	it(
		"is not shown to pass by a Vitest run that holds no other file",
		() => {
			const w = built([{ path: "pkg/foo_test.go" }]);
			const { data, verdict } = perform(
				w.dir,
				`odin reprove-red --commit ${w.Y} --base ${w.X} --link node_modules -- node node_modules/vitest/vitest.mjs run --outputFile={report} {tests}`,
			).envelope;
			expect(verdict).toBe("uncertain");
			expect(data.green.why).toContain("pkg/foo_test.go (no result)");
		},
		TIMEOUT,
	);
});

describe("whole-file tests of one language", () => {
	it.each([
		[
			"a line from before the run was kept still counts for the only call",
			undefined,
			"review-or-accept",
		],
		[
			"a Python run by hand is no proof of a JavaScript test",
			PYTHON,
			"red-owed",
		],
		[
			"a Playwright run by hand is no proof of a Vitest file",
			{ language: "other", runner: "e2e npx playwright test" },
			"red-owed",
		],
		[
			"a runner nobody planned is none either",
			{ language: "other", runner: ". go test ./..." },
			"red-owed",
		],
		[
			"the planned runner started another way counts",
			{ language: "other", runner: ". npx vitest run" },
			"review-or-accept",
		],
		[
			"a Python run by hand is no proof of a file of neither language",
			PYTHON,
			"red-owed",
			"deploy/docker-compose.test.yml",
		],
	])(
		"%s",
		(_, whole, state, path = JS) => {
			const w = built([{ path }]);
			preflightAt(w.dir, w.Y, "acceptable", { base: w.X });
			wholeAt(w, whole);
			expect(next(w.dir).envelope.data.state).toBe(state);
		},
		TIMEOUT,
	);

	it.each([
		[
			"a line that says what it ran",
			{ language: "other", runner: ". node vitest" },
		],
		["a line from before that was kept", undefined],
	])(
		"reds expected on two bases are two runs, told apart by the base: %s",
		(_, whole) => {
			const w = built([{ path: JS }, { path: "tests/c.test.mjs" }]);
			git(w.dir, "commit", "-q", "--allow-empty", "-m", "more");
			const Z = git(w.dir, "rev-parse", "HEAD");
			approved(
				w.dir,
				S1,
				writtenSlice(
					linesOf([
						{ path: JS, red: w.X },
						{ path: "tests/c.test.mjs", red: w.Y },
					]),
				),
				["parse-v1"],
			);
			preflightAt(w.dir, Z, "acceptable", { base: w.X });
			wholeAt({ ...w, Y: Z }, whole);
			const owed = next(w.dir).envelope;
			expect(owed.data.state).toBe("red-owed");
			expect(owed.next).toContain(`--base ${w.Y}`);
			wholeAt({ ...w, Y: Z, X: w.Y }, whole);
			expect(next(w.dir).envelope.data.state).toBe("review-or-accept");
		},
		TIMEOUT,
	);
});

describe("what the proof line keeps of a run with no named test", () => {
	const run = (w, words) =>
		odin(w.dir, [
			"reprove-red",
			"--slice-file",
			S1,
			"--commit",
			w.Y,
			"--base",
			w.X,
			...words,
			"--",
			process.execPath,
			"side.mjs",
			"--junitxml={report}",
		]);

	it(
		"the language the run took, also when the call did not say it",
		() => {
			const w = built([{ path: JS }]);
			put(w.dir, "side.mjs", SIDE);
			run(w, []);
			expect(records(w.dir).at(-1).whole).toEqual({
				language: "other",
				runner: expect.stringMatching(/^\. .*side\.mjs /),
			});
		},
		TIMEOUT,
	);

	it(
		"nothing of the language when the call broke before it had one, and nothing at all for a named test",
		() => {
			const w = built([{ path: PY }, { path: JS }]);
			expect(run(w, []).envelope.status).toBe("broken");
			expect(records(w.dir).at(-1)).toMatchObject({
				verdict: "broken",
				whole: { language: null },
			});
			run(w, ["--test", `${JS}::B1: adds`]);
			expect(records(w.dir).at(-1)).not.toHaveProperty("whole");
		},
		TIMEOUT,
	);
});

describe("answers: which call of the plan a run answers", () => {
	const VITEST = { language: "other", runner: ". node vitest" };
	const PLAYWRIGHT = { language: "other", runner: "e2e node playwright" };
	const DATA = { language: null, runner: ". node data" };

	it.each([
		["the only call, by another runner", VITEST, [], PLAYWRIGHT, false],
		[
			"the only call, by its runner started another way",
			VITEST,
			[],
			{ language: "other", runner: ". pnpm exec vitest run" },
			true,
		],
		[
			"the only call, by its runner in another folder",
			VITEST,
			[],
			{ language: "other", runner: "web node vitest" },
			false,
		],
		[
			"the only call, by a folder named like its runner",
			VITEST,
			[],
			{ language: "other", runner: "vitest npx jest" },
			false,
		],
		[
			"the only call with no runner found, by one completed by hand",
			{ language: "other", runner: null },
			[],
			PLAYWRIGHT,
			true,
		],
		[
			"the only call, for files no known runner can run, by a bare one",
			{ language: "other", runner: null, isForeign: true },
			[],
			{ language: "other", runner: ". jest" },
			false,
		],
		[
			"the only call with neither language nor runner, by a Python run",
			{ language: null, runner: null },
			[],
			PYTHON,
			false,
		],
		[
			"the only call with no language, by a Python run",
			DATA,
			[],
			PYTHON,
			false,
		],
		["the other language", VITEST, [], PYTHON, false],
		["another runner beside it", VITEST, [PLAYWRIGHT], PLAYWRIGHT, false],
		["its own runner beside another", VITEST, [PLAYWRIGHT], VITEST, true],
		[
			"another runner beside the other language",
			VITEST,
			[PYTHON],
			PLAYWRIGHT,
			false,
		],
		["a call with no language beside one", DATA, [PYTHON], PYTHON, false],
		[
			"its own run, which took a language",
			DATA,
			[PYTHON],
			{ ...DATA, language: "python" },
			true,
		],
		[
			"a call with no runner found, by a rival's",
			{ language: "other", runner: null },
			[VITEST],
			VITEST,
			false,
		],
		[
			"a call with no runner found, by one completed by hand",
			{ language: "other", runner: null },
			[VITEST],
			PLAYWRIGHT,
			true,
		],
		["a silent line beside another call", VITEST, [PYTHON], null, false],
		["a silent line for the only call", VITEST, [], null, true],
	])("%s", (...[, call, others, ran, expected]) => {
		expect(answers(call, others)(ran)).toBe(expected);
	});

	it("a call is read from its words before `--`, a named test is none", () => {
		expect(
			wholeRunOf(["--language", "other", "--in", "e2e", "--", "node", "a b"]),
		).toEqual({ language: "other", runner: "e2e node 'a b'" });
		expect(wholeRunOf(["--commit", "c"])).toEqual({
			language: null,
			runner: null,
		});
		expect(wholeRunOf(["--test", "a::b", "--", "node"])).toBeNull();
		expect(wholeRunOf(["--", "node", "--test"])).toMatchObject({
			runner: ". node --test",
		});
	});
});
