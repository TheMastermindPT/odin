// tests/eval-home.test.mjs — eval case files name checkouts as ${ODIN_EVAL_HOME}/...,
// the harness finds the private cases under ODIN_EVAL_PACK, and a path that needs
// either variable while it is unset is an error, never a wrong path.

import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	EVAL_PACK_VAR,
	evalHomePath,
	evalPackPath,
	expandEvalHome,
	readCase,
} from "../evals/harness/eval-home.mjs";

const env = { ODIN_EVAL_HOME: "D:\\evals\\" };

describe("eval-home", () => {
	it("expands every ${ODIN_EVAL_HOME} with forward slashes and no trailing slash", () => {
		expect(
			expandEvalHome("${ODIN_EVAL_HOME}/a and ${ODIN_EVAL_HOME}/b", env),
		).toBe("D:/evals/a and D:/evals/b");
		expect(evalHomePath("SampleApp-evals/wt-head", env)).toBe(
			"D:/evals/SampleApp-evals/wt-head",
		);
	});

	it("leaves text without the variable alone, even when it is unset", () => {
		expect(expandEvalHome('{"worktree": "./wt"}', {})).toBe(
			'{"worktree": "./wt"}',
		);
	});

	it("names the variable when a case needs it and it is unset", () => {
		expect(() => expandEvalHome("${ODIN_EVAL_HOME}/x", {})).toThrow(
			/^set ODIN_EVAL_HOME to the folder that holds the eval checkouts/,
		);
		expect(() => evalHomePath("x", { ODIN_EVAL_HOME: "" })).toThrow(
			/ODIN_EVAL_HOME/,
		);
	});

	it("reads a case file with the variable expanded", () => {
		const dir = mkdtempSync(join(tmpdir(), "odin-eval-home-"));
		try {
			const file = join(dir, "case.json");
			writeFileSync(file, '{"worktree": "${ODIN_EVAL_HOME}/wt"}');
			expect(readCase(file, env)).toEqual({ worktree: "D:/evals/wt" });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});

describe("eval-pack", () => {
	it("is named by ODIN_EVAL_PACK", () => {
		expect(EVAL_PACK_VAR).toBe("ODIN_EVAL_PACK");
	});

	it("joins a relative path under the pack with forward slashes and no doubled slash", () => {
		expect(
			evalPackPath("evals/cases/deep-review/DR-1.json", {
				ODIN_EVAL_PACK: "D:\\private\\eval-pack\\",
			}),
		).toBe("D:/private/eval-pack/evals/cases/deep-review/DR-1.json");
		expect(
			evalPackPath("evals/cases", { ODIN_EVAL_PACK: "/home/me/pack" }),
		).toBe("/home/me/pack/evals/cases");
	});

	it("never reads ODIN_EVAL_HOME in its place", () => {
		expect(() =>
			evalPackPath("evals/cases", { ODIN_EVAL_HOME: "D:/evals" }),
		).toThrow(/ODIN_EVAL_PACK/);
	});

	it("names the variable and what the folder holds when it is unset or empty", () => {
		expect(() => evalPackPath("evals/cases", {})).toThrow(
			/^set ODIN_EVAL_PACK to the private eval pack folder \(it holds evals\/cases\//,
		);
		expect(() => evalPackPath("evals/cases", { ODIN_EVAL_PACK: "" })).toThrow(
			/ODIN_EVAL_PACK/,
		);
	});
});

describe("gen-zero-fixture (PR24 A3)", () => {
	it("a missing ODIN_EVAL_PACK stops the run before --out is deleted or written", () => {
		const dir = mkdtempSync(join(tmpdir(), "odin-gen-zero-"));
		try {
			const out = join(dir, "out");
			mkdirSync(out);
			writeFileSync(join(out, "keep.txt"), "mine\n");
			const env = { ...process.env };
			delete env.ODIN_EVAL_PACK;
			const run = spawnSync(
				process.execPath,
				[
					fileURLToPath(
						new URL("../evals/harness/gen-zero-fixture.mjs", import.meta.url),
					),
					"--out",
					out,
				],
				{ encoding: "utf-8", env },
			);
			expect(run.status).not.toBe(0);
			expect(run.stderr).toContain("ODIN_EVAL_PACK");
			expect(readdirSync(out)).toEqual(["keep.txt"]);
			expect(readFileSync(join(out, "keep.txt"), "utf-8")).toBe("mine\n");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
