// vitest.config.mjs — vitest configuration for the odin plugin.
//
// Every test lives in the flat `tests/` tree (outside plugin source, so tests never
// ship with the plugin) and runs under Vitest: `pnpm test` = `vitest run`. Tests reach
// the code under test via `../skills/...`, `../hooks/...`, `../evals/...` and
// `../scripts/...`; shared test helpers sit in `tests/helpers/`, fixtures in
// `tests/fixtures/`. Most suites keep `node:assert` assertions inside describe/it.

import { defineConfig } from "vitest/config";
import { scaled } from "./tests/helpers/timeout.mjs";

export default defineConfig({
	test: {
		include: ["tests/**/*.{test,spec}.{mjs,ts}"],
		exclude: ["**/node_modules/**", "**/.stryker-tmp/**", "**/reports/**"],
		environment: "node",
		// Tests spawn the hooks, which are silent in a session of `odin run`. And they call
		// `odin queue`, which must not wait for this computer to be free.
		env: {
			ODIN_RUN: "",
			ODIN_QUEUE_FREE_GB: "0",
			ODIN_QUEUE_MAX_CPU: "100",
		},
		// 30 s per test and per hook, stretched by ODIN_TEST_TIMEOUT_SCALE
		// (tests/helpers/timeout.mjs). Many tests that spawn a few processes rely on these
		// defaults, and spawning tests under WSL or on a loaded machine routinely exceed
		// Vitest's own 5 s. Files that need more still pass their own TEST_TIMEOUT.
		// tests/test-timeout-scale.test.mjs keeps them from being lowered back.
		testTimeout: scaled(30_000),
		hookTimeout: scaled(30_000),
		// An empty run means the include glob broke — fail loudly instead of passing.
		passWithNoTests: false,
		coverage: {
			provider: "v8",
			reporter: ["text", "html", "lcov"],
			reportsDirectory: "coverage",
			// The plugin's real source modules (not the tests, which all sit in tests/).
			// store.mjs is the refactor + 90+ mutation target.
			include: [
				"skills/_shared/**/*.mjs",
				"skills/**/_helpers/**/*.mjs",
				"evals/harness/**/*.mjs",
				"hooks/**/*.mjs",
				"src/**/*.ts",
			],
			exclude: ["tests/**"],
		},
	},
});
