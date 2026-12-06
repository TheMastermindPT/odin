// tests/deps-guard.test.mjs — `pnpm deps` never reads a run that checked nothing as clean
// (degrade-distinguishes-broken): scripts/dev/deps.mjs.

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { depsVerdict } from "../scripts/dev/deps.mjs";

const rule = (severity, name = "r") => ({ severity, name });
const result = (sources, violations = []) => ({
	modules: sources.map((source) => ({ source })),
	summary: { violations },
});

describe("depsVerdict", () => {
	it("calls a run that cruised no modules broken", () => {
		expect(depsVerdict(result([]), 0)).toEqual({
			broken: "dependency-cruiser cruised 0 modules",
		});
		expect(depsVerdict({}, 0).broken).toBe(
			"dependency-cruiser cruised 0 modules",
		);
	});

	it("calls a run broken when tracked .ts files exist but none was cruised", () => {
		const verdict = depsVerdict(result(["a.mjs"]), 3);
		expect(verdict.broken).toMatch(
			/^3 tracked \.ts file\(s\) but no \.ts module cruised/,
		);
	});

	it("accepts .ts, .mts and .cts modules as cruised TypeScript", () => {
		for (const source of ["a.ts", "a.mts", "a.cts"]) {
			expect(depsVerdict(result([source]), 1)).toEqual({
				lines: [],
				errors: 0,
			});
		}
	});

	it("reads a run with no .ts files to check as clean when it has no violations", () => {
		expect(depsVerdict(result(["a.mjs"]), 0)).toEqual({ lines: [], errors: 0 });
	});

	it("lists every violation and counts only errors", () => {
		const verdict = depsVerdict(
			result(
				["a.mjs"],
				[
					{ from: "a.mjs", to: "b.mjs", rule: rule("error", "no-x") },
					{ from: "a.mjs", to: "c.mjs", rule: rule("warn", "no-y") },
				],
			),
			0,
		);
		expect(verdict).toEqual({
			lines: ["error no-x: a.mjs -> b.mjs", "warn no-y: a.mjs -> c.mjs"],
			errors: 1,
		});
	});
});

describe(".dependency-cruiser.cjs test-file rules", () => {
	const config = createRequire(import.meta.url)("../.dependency-cruiser.cjs");
	const testPaths = config.forbidden.flatMap((r) =>
		[r.from?.pathNot, r.to?.path].filter(
			(p) => typeof p === "string" && p.includes("spec|test"),
		),
	);

	it("every test-file pattern matches TypeScript and JavaScript tests alike", () => {
		expect(testPaths).toHaveLength(3);
		for (const pattern of testPaths) {
			const re = new RegExp(pattern);
			for (const path of [
				"tests/a.test.ts",
				"src/b.spec.mts",
				"tests/c.test.cts",
				"tests/d.test.mjs",
				"tests/e.spec.js",
				"tests/f.test.cjs",
			])
				expect(re.test(path), `${pattern} on ${path}`).toBe(true);
			expect(re.test("src/packet.ts")).toBe(false);
		}
	});
});
