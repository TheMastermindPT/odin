// tests/fixture-zoo-shared-venv.test.mjs — the zoo's shared pytest venv (W3a S3-7): its
// folder lives outside the zoo, so when making the venv fails (no network, a uv error),
// the folder is removed before the error reaches the caller, never left behind in the
// OS temp folder. The install is failed by hand, so no uv and no network are needed.

import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { sharedPytestVenv } from "./fixtures/zoo/python.mjs";

describe("sharedPytestVenv", () => {
	it("a failed install removes the venv folder and rethrows its error", () => {
		const seen = [];
		const failing = (dir) => {
			seen.push(dir);
			expect(existsSync(dir)).toBe(true);
			throw new Error("uv pip install: offline");
		};
		expect(() => sharedPytestVenv({ make: failing })).toThrow(
			"uv pip install: offline",
		);
		expect(seen).toHaveLength(1);
		expect(existsSync(seen[0])).toBe(false);
	});

	it("a made venv keeps its folder until remove()", () => {
		const venv = sharedPytestVenv({ make: () => {} });
		expect(existsSync(venv.dir)).toBe(true);
		venv.remove();
		expect(existsSync(venv.dir)).toBe(false);
	});
});
