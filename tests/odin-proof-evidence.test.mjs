// tests/odin-proof-evidence.test.mjs: proof-log-v1 B11. `odin evidence --reprove` runs
// each slice's `data.reprove` line through `odin reprove-red`'s own command
// (evidence-gates.ts runReproveLine), so that run is a writer: one red line for the
// slice lands in the caller's shard. The evidence's own preflight calls runPreflight
// directly and writes no line.

import { afterEach, describe, expect, it } from "vitest";
import {
	callEvidence,
	cleanupEvidenceFixtures,
	evidenceRepo,
	ghWorld,
	HOOK_TEST,
	SLICE_FILE,
} from "./helpers/evidence.ts";
import { records } from "./helpers/proof-fixtures.mjs";
import { scaled } from "./helpers/timeout.mjs";

const TIMEOUT = scaled(120_000);
afterEach(cleanupEvidenceFixtures);

const VITEST = "node_modules/vitest/vitest.mjs";

// Slice s1 built on feat/x, so its head Y is the slice's commit.
const CONTRACT = `---
date: d
author: a
commit: c
branch: feat/x
repository: r
build_branch: feat/x
status: in-progress
---

# Slice s1

### Test Contract: s1

- **Behavior B1**: Any git push asks.
  - Test: \`asks before any git push\` -> \`tests/hook.test.mjs\`
`;

describe("B11: an evidence reprove run is a writer", () => {
	it(
		"odin evidence --reprove leaves one red line for s1 in the caller's shard, none for its preflight",
		() => {
			const r = evidenceRepo();
			r.commit("chore: ignore\n", { ".gitignore": "node_modules/\n" });
			r.put(VITEST, "");
			const Y = r.commit("feat: hook (s1)\n\nRed: seen\n", {
				[SLICE_FILE]: CONTRACT,
				"tests/hook.test.mjs": HOOK_TEST,
			});
			const world = ghWorld();
			const run = callEvidence(
				["--base", "main", "--head", "HEAD", "--reprove"],
				r.dir,
				world.env(),
			);
			expect(run.env.status).toBe("ok");
			expect(run.env.data?.card.slices[0]?.calls).toHaveLength(1);
			const lines = records(r.dir);
			expect(lines).toEqual([
				expect.objectContaining({
					kind: "red",
					feature: "alpha",
					slice: "s1",
					commit: Y,
				}),
			]);
		},
		TIMEOUT,
	);
});
