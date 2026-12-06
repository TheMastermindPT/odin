// evidence-out.test.ts: where `odin evidence --out` may write (src/evidence-out.ts),
// in-process: a git dir git cannot name is broken, never the work tree by default.

import { afterEach, describe, expect, it } from "vitest";
import { outPath } from "../src/evidence-out.ts";
import type { Range } from "../src/evidence-range.ts";
import { cleanupEvidenceFixtures, tempDir } from "./helpers/evidence.ts";

afterEach(cleanupEvidenceFixtures);

describe("outPath", () => {
	it("is broken when git rev-parse --git-dir fails, never a silent default", () => {
		const dir = tempDir("odin-evidence-out-");
		const range = { root: dir } as Range;
		expect(() => outPath(range, "card.md", dir)).toThrow(
			/git rev-parse --git-dir failed/,
		);
	});
});
