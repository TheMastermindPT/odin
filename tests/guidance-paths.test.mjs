// tests/guidance-paths.test.mjs: skills/_shared/guidance-paths.mjs, the one owner of
// where a Living Guidance file lives (Graduate-to-Rule S2, G18): the shadow tree's root
// and file name, the inline file name, and the path builder every reader uses
// (hooks/inject-guidance.mjs, src/guidance-staleness.ts, src/packet-rules.ts,
// src/lessons.ts). The root folder is "." or "", as each caller names it.

import { describe, expect, it } from "vitest";
import {
	GUIDANCE_ROOT,
	guidanceFileOf,
	INLINE_GUIDE,
	SHADOW_GUIDE,
} from "../skills/_shared/guidance-paths.mjs";

describe("guidance paths", () => {
	it("names the shadow root, the shadow file and the inline file", () => {
		expect([GUIDANCE_ROOT, SHADOW_GUIDE, INLINE_GUIDE]).toEqual([
			".odin/guidance",
			"architecture.md",
			"AGENTS.md",
		]);
	});

	it.each([
		["inline", "src/handlers", "src/handlers/AGENTS.md"],
		["inline", ".", "AGENTS.md"],
		["inline", "", "AGENTS.md"],
		["shadow", "src/handlers", ".odin/guidance/src/handlers/architecture.md"],
		["shadow", ".", ".odin/guidance/architecture.md"],
		["shadow", "", ".odin/guidance/architecture.md"],
	])("%s %j -> %s", (mode, folder, path) => {
		expect(guidanceFileOf(folder, mode)).toBe(path);
	});
});
