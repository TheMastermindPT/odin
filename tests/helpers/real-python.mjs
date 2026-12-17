// tests/helpers/real-python.mjs: a real Python 3.8+ for the tests that run one, found on
// PATH as python3 or python. Without one such a test skips, naming why; with
// ODIN_ZOO_REQUIRE_PYTHON=1 (CI) it fails instead, so the real interpreter is never
// silently left out.

import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { spawnToolSync } from "../../skills/_shared/spawn-tool.mjs";

const PROBE =
	"import sys; print(sys.executable if sys.version_info >= (3, 8) else '')";

/** The executable of the first Python 3.8+ on PATH, or undefined. */
const findPython = () => {
	for (const bin of ["python3", "python"]) {
		const run = spawnToolSync(bin, ["-c", PROBE], { encoding: "utf-8" });
		const exe = run.status === 0 ? run.stdout.trim() : "";
		if (exe) return exe;
	}
	return undefined;
};

export const REAL_PYTHON = findPython();
const REQUIRED = process.env.ODIN_ZOO_REQUIRE_PYTHON === "1";

/** `it` for a test that runs a real Python: skipped when none is on PATH, unless
    ODIN_ZOO_REQUIRE_PYTHON=1 makes a missing one fail the test. */
export const itPython = (name, test, timeout) =>
	it.skipIf(REAL_PYTHON === undefined && !REQUIRED)(
		`${name}${REAL_PYTHON === undefined ? " (skipped: no Python 3.8+ on PATH)" : ""}`,
		() => {
			if (REAL_PYTHON === undefined)
				throw new Error("ODIN_ZOO_REQUIRE_PYTHON=1 but no Python 3.8+ on PATH");
			return test(REAL_PYTHON);
		},
		timeout,
	);

/** A `.venv` made by the real Python without pip, in its own temp folder; `remove()`
    deletes it. */
export const bareVenv = () => {
	const dir = mkdtempSync(join(tmpdir(), "odin-facts-venv-"));
	const res = spawnSync(
		REAL_PYTHON,
		["-m", "venv", "--without-pip", join(dir, ".venv")],
		{ encoding: "utf-8" },
	);
	if (res.status !== 0) throw new Error(`venv: ${res.stderr || res.error}`);
	return { dir, remove: () => rmSync(dir, { recursive: true, force: true }) };
};
