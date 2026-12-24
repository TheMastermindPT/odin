// ratchet-cleanup.test.ts: the rule ratchets' temp folder (TEMP_PREFIX.rules) is removed
// with retries, and a removal that still fails never replaces the result: it becomes a
// `cleanup:` diagnostic (Graduate-to-Rule S1, round 1, F13). Seam: node:fs's rmSync,
// mocked in this file only, fails for the rule temp folders while `failRemove` is set.

import { existsSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TEMP_PREFIX } from "../skills/_shared/odin-temp.mjs";
import { cleanupEvidenceFixtures } from "./helpers/evidence.ts";
import { useFakeAstGrep } from "./helpers/fake-ast-grep.ts";
import { ratchet, repoWith, ruleEntry } from "./helpers/rule-ratchet.ts";
import { scaled } from "./helpers/timeout.mjs";

type NodeFs = typeof import("node:fs");

const fs = vi.hoisted(() => ({
	failRemove: false,
	removed: [] as { path: string; options: unknown }[],
	kept: [] as string[],
}));

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<NodeFs>();
	const rmSync: typeof actual.rmSync = (path, options) => {
		const at = String(path);
		if (at.includes(TEMP_PREFIX.rules)) {
			fs.removed.push({ path: at, options });
			if (fs.failRemove) {
				fs.kept.push(at);
				throw Object.assign(new Error("EPERM: operation not permitted"), {
					code: "EPERM",
				});
			}
		}
		actual.rmSync(path, options);
	};
	return { ...actual, default: { ...actual, rmSync }, rmSync };
});

const TIMEOUT = scaled(60_000);

afterEach(async () => {
	const actual = await vi.importActual<NodeFs>("node:fs");
	for (const dir of fs.kept)
		actual.rmSync(dir, { recursive: true, force: true });
	fs.failRemove = false;
	fs.removed = [];
	fs.kept = [];
	vi.unstubAllEnvs();
	cleanupEvidenceFixtures();
});

const TEST_TEXT = 'id: no-evil\nvalid:\n  - "ok(1)"\ninvalid:\n  - "evil(1)"\n';
const PASS = "Running 1 tests\nPASS no-evil  ..\ntest result: ok. 1 passed;\n";

/** A repository with the `no-evil` rule ratchet baselined at its count, and its test. */
const ruleRepo = () => {
	const r = repoWith([ruleEntry("no-evil")]);
	r.baseline({ "no-evil": 4 });
	r.put(".odin/rules/tests/no-evil-test.yml", TEST_TEXT);
	return r;
};

describe.each([
	{ name: "the count", args: [] as string[] },
	{ name: "--update", args: ["--update"] },
	{ name: "--selftest", args: ["--selftest"] },
])("$name: the temp folder", ({ args }) => {
	it(
		"is removed with retries",
		() => {
			useFakeAstGrep({ FAKE_SG_TEST_STDOUT: PASS });
			const { env } = ratchet(ruleRepo().dir, args);
			expect(env.verdict).toBe("acceptable");
			expect(fs.removed).toHaveLength(1);
			expect(fs.removed[0]?.options).toMatchObject({
				recursive: true,
				force: true,
				maxRetries: 3,
				retryDelay: 100,
			});
			expect(existsSync(fs.removed[0]?.path ?? "")).toBe(false);
			expect(env.diagnostics.join("\n")).not.toContain("cleanup:");
		},
		TIMEOUT,
	);

	it(
		"that cannot be removed is a cleanup diagnostic, never the result",
		() => {
			useFakeAstGrep({ FAKE_SG_TEST_STDOUT: PASS });
			fs.failRemove = true;
			const { exitCode, env } = ratchet(ruleRepo().dir, args);
			expect(exitCode).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(env.diagnostics).toContain(
				`cleanup: ${fs.kept[0]} kept: EPERM: operation not permitted; odin clean removes it`,
			);
		},
		TIMEOUT,
	);
});
