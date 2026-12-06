// real-ast-grep.ts: the gate for tests that run the real ast-grep, mirroring
// ODIN_ZOO_REQUIRE_PYTHON. Without an ast-grep on PATH such a test skips; with
// ODIN_REQUIRE_AST_GREP=1 (CI, check:linux) it runs and fails instead, so the real tool
// is never silently left out of the gate. `@ast-grep/cli` is a devDependency, so under
// `pnpm test` the real binary is node_modules/.bin/ast-grep.

import { it } from "vitest";
import { spawnToolSync } from "../../skills/_shared/spawn-tool.mjs";

/** True when an ast-grep that says so runs from this PATH. */
const astGrepRuns = (): boolean => {
	const run = spawnToolSync("ast-grep", ["--version"], { encoding: "utf-8" });
	return run.status === 0 && /ast-grep/i.test(run.stdout);
};

export const AST_GREP_REQUIRED = process.env.ODIN_REQUIRE_AST_GREP === "1";
export const REAL_AST_GREP = astGrepRuns();

/** `it` for a test that runs the real ast-grep: skipped when it is missing, unless
    ODIN_REQUIRE_AST_GREP=1, which makes a missing ast-grep fail the test. */
export const itReal = (
	name: string,
	test: () => void,
	timeout: number,
): void => {
	it.skipIf(!REAL_AST_GREP && !AST_GREP_REQUIRED)(
		name,
		() => {
			if (!REAL_AST_GREP)
				throw new Error(
					"ODIN_REQUIRE_AST_GREP=1 but ast-grep is not installed",
				);
			test();
		},
		timeout,
	);
};
