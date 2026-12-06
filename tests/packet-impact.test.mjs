// tests/packet-impact.test.mjs — src/packet-impact.ts coChange, the co-change neighbours
// `odin packet` and `odin seam-fit` read from git history. A file in the tool's own
// `.odin/` folder, at any depth, is never a neighbour (isToolHome): it is not product code.
// A real temporary git repository.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { coChange } from "../src/packet-impact.ts";
import { git, initRepo } from "./helpers/git-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const dirs = [];
afterEach(() => {
	for (const dir of dirs.splice(0))
		rmSync(dir, { recursive: true, force: true });
});

describe("coChange", () => {
	it(
		"never names a tool-home file, nested ones included, as a neighbour",
		() => {
			const dir = initRepo(
				join(realPosix(mkdtempSync(join(tmpdir(), "odin-impact-"))), "repo"),
			);
			dirs.push(dirname(dir));
			for (let i = 0; i < 2; i++) {
				for (const file of [
					"src/a.ts",
					".odin/x.md",
					"pkg/.odin/y.md",
					"lib/z.ts",
				]) {
					mkdirSync(dirname(join(dir, file)), { recursive: true });
					writeFileSync(join(dir, file), `v${i}\n`);
				}
				git(dir, "add", "-A");
				git(dir, "commit", "-q", "-m", `c${i}`);
			}
			const result = coChange(dir, "HEAD", ["src/a.ts"]);
			expect(result.available).toBe(true);
			expect(result.neighbours.map((n) => n.path)).toEqual(["lib/z.ts"]);
		},
		scaled(30_000),
	);
});
