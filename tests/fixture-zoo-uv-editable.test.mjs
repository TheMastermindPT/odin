// tests/fixture-zoo-uv-editable.test.mjs — fixture zoo: a uv editable install.
// `uv pip install -e .` writes a `.pth` that points the venv back at the checkout's
// `src/`. The re-proof links that venv into its scratch copy of the base, so without a
// guard the base run would import the developer's working code (where the slice's
// package already exists) instead of the base's, and a red slice would read green. Run
// the way the developer runs it (`odin preflight`, then `odin reprove-red` with its
// re-proof line, real pytest), the import guard must keep the run on the base's code: the
// slice re-proves red. Needs uv and a Python uv can use (fixtures/zoo/python.mjs);
// without them the case skips, naming why, and with ODIN_ZOO_REQUIRE_PYTHON=1 (CI) it
// fails instead.

import { relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	moduleFile,
	pythonToolchain,
	uvSlice,
} from "./fixtures/zoo/python.mjs";
import {
	cleanupZoo,
	preflightThenReprove,
	ZOO_TIMEOUT,
} from "./fixtures/zoo/repo.mjs";

afterEach(cleanupZoo);

const TOOLCHAIN = pythonToolchain();
const TEST = "tests/test_reports.py";
const TITLE = "test_mean_of_two";

describe("fixture zoo: a uv editable install points the venv back at the checkout", () => {
	it(
		"the import guard keeps the scratch run on the base's code, so the slice re-proves red",
		(ctx) => {
			if (TOOLCHAIN.unavailable) ctx.skip(TOOLCHAIN.unavailable);
			// The slice adds a second top-level package beside `ledger`. The editable
			// install's .pth names the checkout's whole `src/`, so only the guard keeps the
			// base run from finding `reports` there (a new submodule of `ledger` would
			// already fail on the scratch copy's own `ledger`, first on PYTHONPATH).
			const project = uvSlice({
				name: "ledger",
				editable: true,
				slice: {
					"src/reports/__init__.py":
						"def mean(xs):\n    return sum(xs) / len(xs)\n",
					[TEST]: `from reports import mean\n\n\ndef ${TITLE}():\n    assert mean([1, 3]) == 2\n`,
				},
			});
			// The lesson's premise: outside any guard, this venv imports the checkout's code.
			const loaded = moduleFile(project.python, "reports", project.repo.dir);
			expect(relative(project.repo.dir, loaded).replaceAll("\\", "/")).toBe(
				"src/reports/__init__.py",
			);

			const { status, preflight, runs } = preflightThenReprove(project.repo, {
				...project,
				behaviors: [{ id: "B1", does: "reports", test: TITLE, file: TEST }],
			});

			expect(status, JSON.stringify(preflight)).toBe(0);
			expect(runs).toHaveLength(1);
			const [run] = runs;
			expect
				.soft(run?.line)
				.toMatch(
					/ --link \.venv -- \.venv\/(Scripts|bin)\/python(\.exe)? -m pytest /,
				);
			expect
				.soft(run?.envelope.verdict, JSON.stringify(run?.envelope))
				.toBe("acceptable");
			expect.soft(run?.envelope.data?.outcome).toBe("red (import)");
			expect.soft(run?.envelope.data?.tests).toEqual([
				{
					id: `${TEST}::${TITLE}`,
					bucket: "failed-import",
					reason: "ModuleNotFoundError: No module named 'reports'",
					green: "green",
					green_why: null,
				},
			]);
		},
		ZOO_TIMEOUT,
	);
});
