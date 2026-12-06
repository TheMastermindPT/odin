// tests/commit-prose.test.mjs: the /odin:commit skill (skills/commit/SKILL.md), its
// decision-ledger rule pinned. Changes under .odin/decisions/** are always committed,
// but under the solo profile of `odin init` git ignores that folder and never shows
// them, so the skill says once that there is nothing to commit there (odin#25).

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SKILL = "skills/commit/SKILL.md";

const read = () =>
	readFileSync(join(ROOT, SKILL), "utf-8").replace(/\r\n/g, "\n");

const NEVER_UNCOMMITTED = "Never leave them uncommitted.";
const SOLO =
	"When .odin/decisions/ is git-ignored (solo profile), there is nothing to commit there; say so once.";

describe("the /odin:commit skill: the decision ledger", () => {
	it("odin#25: right after the never-uncommitted rule, says a git-ignored decisions folder has nothing to commit", () => {
		const text = read();
		expect(text.split(SOLO), `${SKILL} holds once: ${SOLO}`).toHaveLength(2);
		expect(text).toContain(`${NEVER_UNCOMMITTED} ${SOLO}`);
	});
});
