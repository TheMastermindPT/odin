// odin-ratchet-real.test.ts: rule ratchets against the real ast-grep, the pinned
// `@ast-grep/cli` devDependency (Graduate-to-Rule S1, round 1, F2). The gate always runs
// it: CI and check:linux set ODIN_REQUIRE_AST_GREP=1, so a missing ast-grep fails these
// tests instead of skipping them. And since node_modules/.bin now holds an ast-grep, the
// "ast-grep missing" tests must isolate PATH: the guard here proves the isolated PATH
// resolves none.

import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { findCommand, spawnToolSync } from "../skills/_shared/spawn-tool.mjs";
import { cleanupEvidenceFixtures } from "./helpers/evidence.ts";
import { useNoAstGrep } from "./helpers/fake-ast-grep.ts";
import { itReal, REAL_AST_GREP } from "./helpers/real-ast-grep.ts";
import {
	HEADER,
	ratchet,
	repoWith,
	rowOf,
	ruleEntry,
	ruleText,
} from "./helpers/rule-ratchet.ts";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(60_000);

afterEach(() => {
	vi.unstubAllEnvs();
	cleanupEvidenceFixtures();
});

describe("the real ast-grep is part of the gate", () => {
	it("CI's pnpm test step sets ODIN_REQUIRE_AST_GREP=1", () => {
		const ci = readFileSync(
			new URL("../.github/workflows/ci.yml", import.meta.url),
			"utf-8",
		);
		expect(ci).toMatch(
			/- run: pnpm test(?: --shard=.+)?\n\s+env:\n(?:\s+\w+: "1"\n)*\s+ODIN_REQUIRE_AST_GREP: "1"/,
		);
	});

	it("CI installs the devDependency's version outside the checkout too", () => {
		const read = (path: string) =>
			readFileSync(new URL(path, import.meta.url), "utf-8");
		const pinned = JSON.parse(read("../package.json")).devDependencies[
			"@ast-grep/cli"
		];
		expect(read("../.github/workflows/ci.yml")).toContain(
			`- run: npm install --global @ast-grep/cli@${pinned}\n`,
		);
	});

	it("@ast-grep/cli is a devDependency pinned to 0.44.0, never a runtime one", () => {
		const pkg = JSON.parse(
			readFileSync(new URL("../package.json", import.meta.url), "utf-8"),
		);
		expect(pkg.devDependencies["@ast-grep/cli"]).toBe("0.44.0");
		expect(pkg.dependencies?.["@ast-grep/cli"]).toBeUndefined();
	});

	it("the missing-ast-grep PATH resolves no ast-grep, though the test PATH holds one", () => {
		if (REAL_AST_GREP) expect(findCommand("ast-grep")).not.toBe("");
		useNoAstGrep();
		expect(findCommand("ast-grep")).toBe("");
		const run = spawnToolSync("ast-grep", ["--version"], {
			encoding: "utf-8",
		});
		expect(run.error).toMatchObject({ code: "ENOENT" });
	});
});

/** The hard fixture: three languages with their own paths, a dot folder, a `[` in a
    name, two ast-grep-ignore lines in one file, an allowed folder, a `.py` file that is
    not UTF-8 (ast-grep skips it silently) and an empty file (ast-grep skips it too). */
const HARD_FILES: Record<string, string | Buffer> = {
	"src/a.ts": "// ast-grep-ignore\nevil(1)\n// ast-grep-ignore\nevil(2)\n",
	"src/[x].ts": "evil(3)\n",
	"lib/b.ts": "evil(4)\n",
	".storybook/main.tsx": "evil(5)\n",
	"ui/c.tsx": "const view = <div>{evil(6)}</div>;\n",
	"src/d.tsx": "evil(7)\n",
	"py/m.py": "evil(8)\n",
	"py/vendored/v.py": "evil(9)\n",
	"py/latin.py": Buffer.from([
		...Buffer.from("# caf"),
		0xe9,
		0x0a,
		...Buffer.from("evil(10)\n"),
	]),
	"src/empty.ts": "",
};

const HARD_RULES = {
	"ts-evil": ruleText("ts-evil"),
	"tsx-evil": ruleText("tsx-evil", "evil($A)", { language: "Tsx" }),
	"py-evil": ruleText(
		"py-evil",
		"evil($A)",
		{ language: "Python" },
		{ ...HEADER, allow: [{ path: "py/vendored/**", reason: "vendored" }] },
	),
};

describe("odin ratchet rule entries over a hard fixture, with the real ast-grep", () => {
	itReal(
		"each rule counts exactly its own files, in where order",
		() => {
			const r = repoWith(
				[
					ruleEntry("ts-evil", ["src/**"]),
					ruleEntry("tsx-evil", ["ui/**", ".storybook/**"]),
					ruleEntry("py-evil", ["py/**"]),
				],
				HARD_FILES,
				HARD_RULES,
			);
			const { exitCode, env } = ratchet(r.dir);
			expect(exitCode).toBe(0);
			expect(rowOf(env, "ts-evil")).toMatchObject({
				count: 3,
				where: ["src/[x].ts:1", "src/a.ts:2", "src/a.ts:4"],
				unsure: [],
				uncounted: null,
			});
			expect(rowOf(env, "tsx-evil")).toMatchObject({
				count: 2,
				where: [".storybook/main.tsx:1", "ui/c.tsx:1"],
				unsure: [],
				uncounted: null,
			});
			expect(rowOf(env, "py-evil")).toMatchObject({
				count: 1,
				where: ["py/m.py:1"],
				unsure: ["py/latin.py"],
				uncounted: null,
			});
		},
		TIMEOUT,
	);
});
