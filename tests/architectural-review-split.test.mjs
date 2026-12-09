// tests/architectural-review-split.test.mjs: Block 4 PR-A verbatim-proof test.
// Proves that skills/architectural-review/SKILL.md is at or under the 24 KB
// limit, KNOWN_OVER_LIMIT is empty, and every block moved out of the pre-split
// SKILL.md (frozen under tests/fixtures/history/) appears byte-for-byte in its
// destination reference file.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	KNOWN_OVER_LIMIT,
	SKILL_MD_LIMIT,
} from "../scripts/dev/skill-sizes.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const readLf = (rel) =>
	readFileSync(join(ROOT, ...rel.split("/")), "utf-8").replace(/\r\n/g, "\n");

const BEFORE_LINES = readLf(
	"tests/fixtures/history/architectural-review-before-block4-pra.md.txt",
).split("\n");

/** 1-based inclusive line slice from the frozen pre-split SKILL.md. */
const sliceLines = (start, end) =>
	BEFORE_LINES.slice(start - 1, end).join("\n");

const VERBATIM_MOVES = [
	[
		"Step 1 auto-pick (L70-76)",
		70,
		76,
		"skills/architectural-review/references/setup-and-model.md",
	],
	[
		"Step 1 target context (L80-83)",
		80,
		83,
		"skills/architectural-review/references/setup-and-model.md",
	],
	[
		"Step 3 DB layer performance enrichment (L135-139)",
		135,
		139,
		"skills/architectural-review/references/setup-and-model.md",
	],
	[
		"Step 3 layer-rules.mjs narrative (L143-149)",
		143,
		149,
		"skills/architectural-review/references/setup-and-model.md",
	],
	[
		"Step 4 skeleton narrative (L157-170)",
		157,
		170,
		"skills/architectural-review/references/setup-and-model.md",
	],
	[
		"Step 5a context isolation & citation contract (L188)",
		188,
		188,
		"skills/architectural-review/references/slop-map.md",
	],
	[
		"Step 5c warrant inputs prose (L206)",
		206,
		206,
		"skills/architectural-review/references/steering-checkpoint.md",
	],
	[
		"Step 5c warrant predicate prose (L215)",
		215,
		215,
		"skills/architectural-review/references/steering-checkpoint.md",
	],
	[
		"Step 8 drift delta details (L295-301)",
		295,
		301,
		"skills/architectural-review/references/drift-and-follow-ups.md",
	],
	[
		"Step 11 item 7b LikeC4 conformance gate body (L334-337)",
		334,
		337,
		"skills/architectural-review/references/synthesis-and-plan.md",
	],
	[
		"Step 12 presentation template (L349-374)",
		349,
		374,
		"skills/architectural-review/references/synthesis-and-plan.md",
	],
	[
		"Guidelines, Subagent Usage, and Important Notes (L381-400)",
		381,
		400,
		"skills/architectural-review/references/setup-and-model.md",
	],
];

describe("architectural-review split under 24 KB (Block 4 PR-A)", () => {
	it("keeps skills/architectural-review/SKILL.md at or under 24,576 bytes", () => {
		const text = readLf("skills/architectural-review/SKILL.md");
		expect(SKILL_MD_LIMIT).toBe(24 * 1024);
		expect(Buffer.byteLength(text, "utf-8")).toBeLessThanOrEqual(
			SKILL_MD_LIMIT,
		);
	});

	it("empties KNOWN_OVER_LIMIT in scripts/dev/skill-sizes.mjs", () => {
		expect([...KNOWN_OVER_LIMIT]).toEqual([]);
	});

	it.each(VERBATIM_MOVES)(
		"moves %s verbatim into %s",
		(_label, start, end, dest) => {
			const block = sliceLines(start, end);
			expect(block.trim().length).toBeGreaterThan(0);
			const target = readLf(dest);
			expect(target).toContain(block);
		},
	);
});
