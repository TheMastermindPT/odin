// tests/fixture-zoo-pytest-exit.test.mjs — fixture zoo: pytest stops loading.
// pytest exits 2 when a test module fails to collect and 4 when a conftest fails to
// import, before any test runs. When the failing import is of a module the slice adds,
// that is the slice's red: `red (import)`, acceptable. When it is a module nobody adds (a
// dependency missing from the venv), nothing was proven: broken, never a verdict. Each
// case runs real pytest in a uv project the way the developer runs a re-proof (`odin
// preflight`, then `odin reprove-red` with its re-proof line). Real pytest's exit codes
// follow the Test line: a whole-file line runs `pytest tests/test_stats.py` and reads a
// module that fails to import as a collection error (exit 2); a titled line runs the
// node id, and pytest exits 4 for the same module ("found no collectors"), as it does for
// a conftest. Needs uv and a Python uv can use (fixtures/zoo/python.mjs); without them
// every case skips, naming why, and with ODIN_ZOO_REQUIRE_PYTHON=1 (CI) it fails instead.

import { relative } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { shellWords } from "../skills/_shared/shell-word.mjs";
import {
	pythonToolchain,
	sharedPytestVenv,
	uvSlice,
} from "./fixtures/zoo/python.mjs";
import {
	cleanupZoo,
	odinIn,
	preflightThenReprove,
	ZOO_TIMEOUT,
} from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

const TOOLCHAIN = pythonToolchain();
// One venv with pytest for every case: none installs anything of its own, and making
// one per case costs the suite time for nothing the cases prove.
let venv;
beforeAll(() => {
	if (!TOOLCHAIN.unavailable) venv = sharedPytestVenv();
}, ZOO_TIMEOUT);
afterAll(() => venv?.remove());

const TEST = "tests/test_stats.py";
const CONFTEST = "tests/conftest.py";
// Not test_b1_*: preflight names a behavior's own `test_<id>` functions even on a
// whole-file Test line, and a whole-file case must run the file alone.
const TITLE = "test_mean_of_two";
const MISSING = "zoo_missing_dependency";
const STATS = "def mean(xs):\n    return sum(xs) / len(xs)\n";
const IMPORTS_STATS = `from ledger.stats import mean\n\n\ndef ${TITLE}():\n    assert mean([1, 3]) == 2\n`;
const PLAIN_TEST = `def ${TITLE}():\n    from ledger.stats import mean\n\n    assert mean([1, 3]) == 2\n`;
// A Test line naming the whole file, no title.
const WHOLE_FILE = null;

const CASES = [
	{
		exit: 2,
		cause: "a test module imports a module the slice adds",
		slice: { [TEST]: IMPORTS_STATS },
		test: WHOLE_FILE,
		verdict: "acceptable",
	},
	{
		exit: 4,
		cause: "a named test's module imports a module the slice adds",
		slice: { [TEST]: IMPORTS_STATS },
		test: TITLE,
		verdict: "acceptable",
	},
	{
		exit: 4,
		cause: "a conftest imports a module the slice adds",
		slice: {
			[CONFTEST]: "from ledger.stats import mean\n",
			[TEST]: PLAIN_TEST,
		},
		test: TITLE,
		verdict: "acceptable",
	},
	{
		exit: 2,
		cause: "a test module imports a module nobody adds",
		slice: { [TEST]: `import ${MISSING}\n${IMPORTS_STATS}` },
		test: WHOLE_FILE,
		verdict: "broken",
	},
	{
		exit: 4,
		cause: "a conftest imports a module nobody adds",
		slice: { [CONFTEST]: `import ${MISSING}\n`, [TEST]: PLAIN_TEST },
		test: TITLE,
		verdict: "broken",
	},
];

/** The slice of `kase` (it also adds `ledger/stats.py`), re-proved as the developer
    does: the one run. */
const reproveCase = ({ slice, test }) => {
	const project = uvSlice({
		name: "ledger",
		slice: { "src/ledger/stats.py": STATS, ...slice },
		venv,
	});
	const named = test === WHOLE_FILE ? {} : { test };
	const { status, preflight, runs } = preflightThenReprove(project.repo, {
		...project,
		behaviors: [{ id: "B1", does: "the mean", file: TEST, ...named }],
	});
	expect(status, JSON.stringify(preflight)).toBe(0);
	expect(runs).toHaveLength(1);
	return runs[0];
};

// A Python call names one test: together these three are refused, and the calls it prints
// instead give each its own word.
describe("fixture zoo: an import red beside tests of another file", () => {
	it(
		"the import red, a failed assertion and a test that passed on the base are each judged by the call printed for it",
		(ctx) => {
			if (TOOLCHAIN.unavailable) ctx.skip(TOOLCHAIN.unavailable);
			const OLD = "tests/test_old.py";
			const { repo, candidate, python } = uvSlice({
				name: "ledger",
				slice: {
					"src/ledger/stats.py": STATS,
					"src/ledger/__init__.py": "RATE = 2\n",
					[TEST]: IMPORTS_STATS,
					[OLD]:
						"import ledger\n\n\ndef test_rate():\n    assert getattr(ledger, 'RATE', 0) == 2\n\n\ndef test_name():\n    assert ledger.__name__ == 'ledger'\n",
				},
				venv,
			});
			const ids = [
				`${TEST}::${TITLE}`,
				`${OLD}::test_rate`,
				`${OLD}::test_name`,
			];
			const refused = odinIn(repo.dir, [
				"reprove-red",
				"--commit",
				candidate,
				...ids.flatMap((id) => ["--test", id]),
				"--link",
				".venv",
				"--",
				relative(repo.dir, python).replaceAll("\\", "/"),
				"-m",
				"pytest",
				"--junitxml={report}",
				"{tests}",
			]);
			expect(refused.status).toBe(2);
			const lines = refused
				.envelope()
				.diagnostics.filter((line) => line.startsWith("odin reprove-red "));
			expect(
				lines.flatMap((line) => {
					const res = odinIn(repo.dir, shellWords(line).slice(1));
					return res
						.envelope()
						.data.tests.map((t) => [t.id, t.bucket, t.green, t.green_why]);
				}),
				refused.stdout,
			).toEqual([
				[ids[0], "failed-import", "green", null],
				[ids[1], "failed", "green", null],
				[ids[2], "passed", null, null],
			]);
		},
		ZOO_TIMEOUT,
	);
});

describe("fixture zoo: pytest stops loading (exit 2 or 4)", () => {
	for (const kase of CASES) {
		it(
			`exit ${kase.exit}, ${kase.cause}: ${kase.verdict}`,
			(ctx) => {
				if (TOOLCHAIN.unavailable) ctx.skip(TOOLCHAIN.unavailable);
				const { status, envelope } = reproveCase(kase);

				if (kase.verdict === "broken") {
					expect.soft(status).toBe(2);
					expect.soft(envelope.verdict).toBe("broken");
					expect.soft(envelope.data).toBeNull();
					expect.soft(envelope.summary).toContain(`exit ${kase.exit}`);
					expect
						.soft(envelope.diagnostics)
						.toContain(
							`load-error: ModuleNotFoundError: No module named '${MISSING}' (not an import of something the slice adds)`,
						);
					return;
				}
				expect.soft(status).toBe(0);
				expect
					.soft(envelope.verdict, JSON.stringify(envelope))
					.toBe("acceptable");
				expect.soft(envelope.data?.outcome).toBe("red (import)");
				expect.soft(envelope.data?.exit).toBe(kase.exit);
				expect
					.soft(envelope.data?.load_errors.join("\n"))
					.toContain("No module named 'ledger.stats'");
				expect.soft(envelope.data?.tests).toEqual(
					kase.test === WHOLE_FILE
						? []
						: [
								expect.objectContaining({
									id: `${TEST}::${TITLE}`,
									bucket: "failed-import",
								}),
							],
				);
			},
			ZOO_TIMEOUT,
		);
	}
});
