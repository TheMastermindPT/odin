// tests/candidate-workflow-split.test.mjs: guards the Block #4 PR-B split of
// skills/_shared/candidate-workflow.md under 24 KB, proving byte-for-byte
// verbatim moves against the frozen pre-split fixture and section-hash
// coverage for all 5 files.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HASHED_FILES } from "../scripts/dev/section-hashes.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const PRE_SPLIT_FIXTURE =
	"tests/fixtures/history/candidate-workflow-before-block4-prb.md.txt";
const CORE_PATH = "skills/_shared/candidate-workflow.md";
const CORE_LIMIT_BYTES = 24 * 1024;

const NEW_SHARED_FILES = [
	"skills/_shared/odin-commands.md",
	"skills/_shared/maps-and-guidance.md",
	"skills/_shared/briefs-and-approvals.md",
	"skills/_shared/review-and-integration.md",
];

const readLf = (rel) =>
	readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");

const baseText = readLf(PRE_SPLIT_FIXTURE);
const baseLines = baseText.split("\n");
const sliceLines = (start, end) => baseLines.slice(start - 1, end).join("\n");

const MOVED_BLOCKS = [
	["skills/_shared/odin-commands.md", 22, 34],
	["skills/_shared/odin-commands.md", 35, 69],
	["skills/_shared/odin-commands.md", 541, 563],
	["skills/_shared/maps-and-guidance.md", 78, 78],
	["skills/_shared/briefs-and-approvals.md", 88, 95],
	["skills/_shared/briefs-and-approvals.md", 102, 121],
	["skills/_shared/briefs-and-approvals.md", 125, 147],
	["skills/_shared/review-and-integration.md", 250, 256],
	["skills/_shared/review-and-integration.md", 266, 272],
	["skills/_shared/review-and-integration.md", 340, 368],
	["skills/_shared/review-and-integration.md", 373, 392],
	["skills/_shared/review-and-integration.md", 488, 507],
];

// Moved, then reworded on purpose: the `odin packet` command line and the sentence on
// its output name `--out` and the packet file (feature-layout-skills.test.mjs pins them).
// Kept, then reworded on purpose: the no-path paragraph also matches a slice's
// `build_branch` (zero-path-prose.test.mjs pins it).
// Moved, then reworded on purpose: the `odin status --all` paragraph says which feature a
// row shows and who moves next (status-modes-prose.test.mjs pins it), and the `odin board`
// paragraph says it reads plain status (map-board-prose.test.mjs pins it).
// Moved, then reworded on purpose: how an earlier proof is renamed or retired
// (earlier-proofs-prose.test.mjs pins it).
// Moved, then reworded on purpose: the `odin decide` paragraph also allows a target under
// `docs/maps/` (decide-prose.test.mjs pins it).
// Kept, then reworded on purpose: only a blocker starts a new review round, and who starts
// another deep-review (candidate-workflow.test.mjs pins the three sentences).
// Kept, then reworded on purpose: approving a slice contract can authorize its build, so
// the planning-only paragraph got shorter, a sentence on clones went, and "User-triaged
// concerns" became "Triaged concerns" (fewer-stops-prose.test.mjs pins the new rule).
// Kept, then reworded on purpose: a recorded build authorization already covers its branch
// and worktree, and the fix-round cap stops for blockers only (candidate-workflow.test.mjs
// and deep-review-lanes.test.mjs pin the cap).
const REWORDED_BLOCKS = [
	// Whose yes an approval is recorded on (approval-provenance-prose.test.mjs pins it).
	[123, 123],
	[176, 178],
	[196, 196],
	[199, 200],
	[296, 297],
	[302, 303],
	[305, 305],
	[308, 309],
	[336, 336],
	// Which changes need no fresh review (fewer-stops-prose.test.mjs pins it).
	[443, 444],
	// Whose question asks for the acceptance (acceptance-prose.test.mjs pins it).
	[454, 454],
	[525, 525],
	// How long a mutation run counts (candidate-workflow.test.mjs pins it).
	[483, 483],
	[70, 70],
	[72, 72],
	[74, 74],
	// What publish writes about dependencies (map-github-prose.test.mjs pins it).
	[76, 76],
	// Which checks run before a review (candidate-workflow.test.mjs pins it).
	[246, 249],
	[257, 265],
	[369, 372],
	[162, 162],
	[314, 314],
	[320, 320],
	[329, 329],
];

const KEPT_BLOCKS = [
	[1, 21],
	[80, 87],
	[97, 101],
	[149, 161],
	[163, 169],
	[170, 175],
	[179, 195],
	[197, 198],
	[201, 245],
	[273, 295],
	[298, 301],
	[304, 304],
	[306, 307],
	[310, 313],
	[315, 319],
	[321, 328],
	[330, 335],
	[337, 341],
	[394, 442],
	[445, 453],
	[455, 482],
	[484, 489],
	[509, 524],
	[526, 540],
];

describe("candidate-workflow.md split guards", () => {
	it("keeps skills/_shared/candidate-workflow.md at or under 24 KB", () => {
		const bytes = Buffer.byteLength(readLf(CORE_PATH), "utf8");
		expect(bytes).toBeLessThanOrEqual(CORE_LIMIT_BYTES);
	});

	it("moves every split block byte-for-byte verbatim from the pre-split fixture into its target file", () => {
		const cache = new Map();
		for (const [target, start, end] of MOVED_BLOCKS) {
			if (!cache.has(target)) cache.set(target, readLf(target));
			const expected = sliceLines(start, end);
			expect(
				cache.get(target),
				`${target} missing verbatim lines ${start}-${end}`,
			).toContain(expected);
		}
	});

	it("keeps every core block byte-for-byte verbatim in candidate-workflow.md with zero dropped non-blank lines", () => {
		const core = readLf(CORE_PATH);
		for (const [start, end] of KEPT_BLOCKS) {
			const expected = sliceLines(start, end);
			expect(
				core,
				`${CORE_PATH} missing verbatim lines ${start}-${end}`,
			).toContain(expected);
		}

		const covered = new Set();
		for (const [, start, end] of MOVED_BLOCKS) {
			for (let n = start; n <= end; n++) covered.add(n);
		}
		for (const [start, end] of [...KEPT_BLOCKS, ...REWORDED_BLOCKS]) {
			for (let n = start; n <= end; n++) covered.add(n);
		}
		for (let n = 1; n <= baseLines.length; n++) {
			if (baseLines[n - 1].trim() !== "") {
				expect(
					covered.has(n),
					`pre-split line ${n} not accounted for in moved or kept blocks`,
				).toBe(true);
			}
		}
	});

	it("registers candidate-workflow.md and all 4 new _shared files in HASHED_FILES", () => {
		for (const rel of [CORE_PATH, ...NEW_SHARED_FILES]) {
			expect(HASHED_FILES).toContain(rel);
		}
	});
});
