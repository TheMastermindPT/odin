// doctor-ast-grep.test.ts: `odin doctor` and `odin init` say that a repository with JS/TS
// tests needs ast-grep, before a slice stops for want of it (src/doctor-ast-grep.ts). Both
// use the install command of skills/_shared/ast-grep-tool.mjs, as `odin doctor --tools` and
// a stopped run do.

import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { astGrepInstall } from "../skills/_shared/ast-grep-tool.mjs";
import { runDoctor } from "../src/doctor.ts";
import { initCommand } from "../src/init.ts";
import { cleanupEvidenceFixtures, tempDir } from "./helpers/evidence.ts";
import { useNoAstGrep } from "./helpers/fake-ast-grep.ts";
import { itReal } from "./helpers/real-ast-grep.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(() => {
	vi.unstubAllEnvs();
	cleanupEvidenceFixtures();
});

/** A git repository holding `files` (untracked, which both commands list). */
const repo = (files: Record<string, string>): string => {
	const dir = tempDir("odin-doctor-ast-grep-");
	execFileSync("git", ["init", "-q"], { cwd: dir });
	for (const [path, text] of Object.entries(files)) {
		mkdirSync(dirname(join(dir, path)), { recursive: true });
		writeFileSync(join(dir, path), text);
	}
	return dir;
};

type Check = { id: string; status: string; summary: string };
const doctor = (cwd: string): Check => {
	const result = runDoctor({ cwd, env: process.env });
	const { checks } = (result as unknown as { data: { checks: Check[] } }).data;
	return checks.find(({ id }) => id === "ast_grep") as Check;
};
const init = (cwd: string): string => {
	const result = initCommand.run([], { cwd } as never) as unknown;
	return (result as { diagnostics: string[] }).diagnostics.join("\n");
};

const TEST = { "src/a.test.ts": 'it("a", () => {});\n' };

describe("a repository with JS/TS tests and no usable ast-grep", () => {
	it(
		"is a problem in doctor and a diagnostic in init, with the install command",
		() => {
			const dir = repo(TEST);
			useNoAstGrep();
			const { status, summary } = doctor(dir);
			expect(status).toBe("problem");
			expect(summary).toMatch(
				/^Odin needs ast-grep [\d.]+ or newer .+ on PATH/,
			);
			expect(summary).toContain(astGrepInstall());
			expect(init(dir)).toBe(`ast-grep: ${summary}`);
		},
		TIMEOUT,
	);

	it(
		"names its own dev dependency as the one that does not count",
		() => {
			const dir = repo({
				...TEST,
				"node_modules/.bin/ast-grep": "",
				".gitignore": "node_modules\n",
			});
			useNoAstGrep();
			expect(doctor(dir).summary).toMatch(
				/node_modules\/\.bin\/ast-grep is inside the repository/,
			);
		},
		TIMEOUT,
	);

	it(
		"reads facts.astGrep, and does not judge with an invalid config",
		() => {
			const config = { version: 1, facts: { astGrep: "../no/such/tool" } };
			const dir = repo({
				...TEST,
				".odin/config.json": JSON.stringify(config),
			});
			expect(doctor(dir).summary).toContain(
				"facts.astGrep ../no/such/tool does not exist",
			);
			writeFileSync(join(dir, ".odin/config.json"), "{");
			expect(doctor(dir).status).toBe("unknown");
		},
		TIMEOUT,
	);
});

describe("a repository that needs none, or has one", () => {
	it(
		"without JS/TS tests, or with some in fixtures only, nothing is missing",
		() => {
			const dir = repo({
				"a_test.go": "package a\n",
				"src/a.ts": "export {};\n",
				"tests/fixtures/a.test.ts": "",
			});
			useNoAstGrep();
			expect(doctor(dir).status).toBe("ok");
			expect(init(dir)).not.toContain("ast-grep");
		},
		TIMEOUT,
	);

	itReal(
		"with a usable ast-grep the check is ok and names its version",
		() => {
			const dir = repo(TEST);
			expect(doctor(dir)).toMatchObject({
				status: "ok",
				summary: expect.stringMatching(
					/^ast-grep \d\S* reads 1 JS\/TS test file$/,
				),
			});
			expect(init(dir)).not.toContain("ast-grep");
		},
		TIMEOUT,
	);
});
