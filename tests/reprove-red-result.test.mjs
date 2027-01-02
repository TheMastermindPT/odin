// tests/reprove-red-result.test.mjs — reprove-red.mjs's structured entry point
// (runReproveRed) and its text form (formatReproveRed): on the same call, the text is
// byte-identical to what the CLI prints, so the result object is the one source both the
// CLI and `odin reprove-red` read. A broken call throws, never returns a result; a call
// the parser rejects throws ReproveUsageError.

import { symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	formatReproveRed,
	ReproveUsageError,
	runReproveRed,
} from "../skills/_shared/reprove-red.mjs";
import {
	cleanup,
	runHelper,
	TEST_TIMEOUT,
	tempDir,
} from "./fixtures/reprove-red-harness.mjs";
import {
	JS_ID,
	jsBucket,
	jsReportMissing,
	jsWhole,
	noTests,
	PY_Y,
	pyConftestRed,
	pyImportRed,
	pyInternalError,
	pySeveral,
	pyUncertain,
	unknownOption,
	unknownRevision,
} from "./fixtures/reprove-red-scenarios.mjs";
import { shortAliasOf } from "./helpers/short-alias.mjs";

afterEach(cleanup);

/** The structured result of a call, from the repository's folder as the test names it
    (on macOS a /var/... path, a symlink to /private/var/...). */
const resultOf = ({ repo, args }) => runReproveRed({ args, cwd: repo });

describe("runReproveRed and formatReproveRed", () => {
	it.each([
		["a named test that failed", () => jsBucket("failed")],
		["a named test that passed", () => jsBucket("passed")],
		["a named test that failed to load", () => jsBucket("failed-to-load")],
		["a whole run that is red", () => jsWhole(1)],
		["a whole run that is green", () => jsWhole(0)],
		["a slice with no tests", noTests],
		["a report the runner never wrote", jsReportMissing],
		["an import red", pyImportRed],
		["a conftest import red", pyConftestRed],
		["an import red with an unavailable test", pyUncertain],
		["a broken run line", pyInternalError],
	])(
		"%s: the formatted result is the CLI's stdout, byte for byte",
		(_name, scenario) => {
			const s = scenario();
			const cli = runHelper(s.args, s.repo);
			expect(cli.status).toBe(0);
			expect(formatReproveRed(resultOf(s))).toBe(cli.stdout);
		},
		TEST_TIMEOUT,
	);

	it(
		"carries each named test's bucket and first-line reason, and the call's args",
		() => {
			const s = jsBucket("failed");
			const result = resultOf(s);
			expect(result).toMatchObject({
				outcome: "red",
				exit: 1,
				tests: [{ id: JS_ID, bucket: "failed", reason: "expected 5, got 0" }],
				args: s.args,
			});
			expect(result.runner).toEqual(
				expect.arrayContaining([
					expect.stringMatching(/--junitxml=.+\.report$/),
				]),
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"names the outcome of a run that pytest stopped while loading",
		() => {
			expect(resultOf(pyUncertain())).toMatchObject({
				outcome: "red (import)",
				tests: [{ id: PY_Y, bucket: "unavailable" }],
			});
			expect(resultOf(pyInternalError())).toMatchObject({
				outcome: "broken",
				broken: "exit 3 (pytest: internal error)",
			});
			expect(resultOf(noTests())).toMatchObject({
				outcome: "no-tests",
				tests: [],
			});
		},
		TEST_TIMEOUT,
	);

	it(
		"throws for a broken call: ReproveUsageError only for a call the parser rejects",
		() => {
			expect(() => resultOf(unknownRevision())).toThrow(
				"unknown revision: no-such-rev",
			);
			expect(() => resultOf(unknownRevision())).not.toThrow(ReproveUsageError);
			expect(() => resultOf(unknownOption())).toThrow(ReproveUsageError);
			expect(() => resultOf(unknownOption())).toThrow(
				"unknown option: --bogus",
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"the CLI prints a refused call's reason and the calls to make instead on stderr",
		() => {
			const s = pySeveral();
			const cli = runHelper(s.args, s.repo);
			expect(cli.status).toBe(2);
			expect(cli.stdout).toBe("");
			const [why, ...calls] = cli.stderr.trimEnd().split("\n");
			expect(why).toMatch(
				/^reprove-red: broken: a Python call proves one test/,
			);
			expect(calls).toHaveLength(2);
			expect(calls[1]).toContain(`--test ${PY_Y} -- `);
		},
		TEST_TIMEOUT,
	);
});

/** Another name of the existing folder `dir`, as a caller's folder can carry one: a
    symlink on POSIX (macOS's /var is one to /private/var), the 8.3 short alias on
    Windows; undefined when the system makes none. */
const aliasOf = (dir) => {
	if (process.platform === "win32") {
		const short = shortAliasOf(dir);
		return short === dir ? undefined : short;
	}
	const via = join(tempDir(), "via");
	try {
		symlinkSync(dir, via, "dir");
		return via;
	} catch {
		return undefined;
	}
};

describe("runReproveRed from a caller's folder named through an alias", () => {
	it(
		"reads the folder as the process would see it, so the result is the CLI's",
		(ctx) => {
			const s = jsBucket("failed");
			const alias = aliasOf(s.repo);
			if (alias === undefined) {
				ctx.skip("this system makes no symlink or 8.3 alias for the folder");
			}
			const cli = runHelper(s.args, s.repo);
			expect(cli.status).toBe(0);
			expect(
				formatReproveRed(runReproveRed({ args: s.args, cwd: alias })),
			).toBe(cli.stdout);
		},
		TEST_TIMEOUT,
	);
});
