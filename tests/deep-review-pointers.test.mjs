// tests/deep-review-pointers.test.mjs — W4-T1 T4: every context pointer in the
// deep-review corpus (SKILL.md and its references/) reaches what it names. A
// pointer is a `references/<f>.md` mention, optionally paired on the same line
// with a `§<Section>` in either word order; the section must be a `## ` heading
// of <f>, read up to its first " (" so "§Gap-Finder (Step 4c)" and
// "§Derived scope flags now" both match their heading. The parsing lives in
// tests/helpers/skill-refs.mjs (W4-T2), shared with research and discover.

import { describe, expect, it } from "vitest";
import { deepReviewCorpus } from "./helpers/deep-review-refs.mjs";
import {
	headingsOf,
	pointersIn,
	resolves as resolvesIn,
	SECTION_DIRECTION,
	SKILL_ONLY_ANCHORS,
	staleDirections,
} from "./helpers/skill-refs.mjs";

const POINTERS = deepReviewCorpus().flatMap(pointersIn);
const resolves = (pointer) => resolvesIn("deep-review", pointer);

describe("deep-review pointer integrity (W4-T1 T4)", () => {
	it("finds the pointers it is meant to check", () => {
		expect(
			POINTERS.filter((p) => p.from === "SKILL.md").length,
		).toBeGreaterThan(30);
	});

	it.each(
		POINTERS.map((p) => [
			`${p.from}:${p.line} -> ${p.folder}/${p.file}${p.section === null ? "" : ` §${p.section.slice(0, 40)}`}`,
			p,
		]),
	)("%s resolves", (_name, pointer) => {
		expect(resolves(pointer)).toBe(true);
	});

	it.each([
		["SKILL.md", "core-prompts.md", "Claim verifier"],
		["SKILL.md", "core-prompts.md", "Precedents lens"],
		["SKILL.md", "core-prompts.md", "Quality and Security lenses"],
		["SKILL.md", "core-prompts.md", "Interaction Sweep"],
		["SKILL.md", "gated-prompts.md", "Wave-1 gated agents"],
		["SKILL.md", "gated-prompts.md", "Spec Conformance"],
		["SKILL.md", "scope-and-lanes.md", "Scope-spec translation table"],
		["SKILL.md", "scope-and-lanes.md", "Helper output branches"],
		["SKILL.md", "high-signal-mode.md", "Wave-2 changes"],
		["SKILL.md", "optional-modes.md", "Cross-model findings"],
		[
			"SKILL.md",
			"artifact-and-presentation.md",
			"Finding IDs, annotations and section rules",
		],
		["references/gated-prompts.md", "gated-prompts.md", "Spec Conformance"],
		["references/high-signal-mode.md", "gated-prompts.md", "Hygiene pass"],
		["references/high-signal-mode.md", "gated-prompts.md", "Boundary lens"],
	])("%s points at %s §%s", (from, file, section) => {
		const hit = POINTERS.filter(
			(p) =>
				p.from === from && p.file === file && p.section?.startsWith(section),
		);
		expect(hit.length).toBeGreaterThan(0);
		expect(hit.every(resolves)).toBe(true);
	});

	it.each([
		["references/core-prompts.md", "quality-surfaces.md"],
		["references/core-prompts.md", "security-sinks.md"],
		["references/high-signal-mode.md", "gated-prompts.md"],
	])("%s names %s, which exists", (from, file) => {
		const hit = POINTERS.filter((p) => p.from === from && p.file === file);
		expect(hit.length).toBeGreaterThan(0);
		expect(hit.every(resolves)).toBe(true);
	});
});

// W4-T1 P4: a reference or template file is read on its own, so "above" or
// "below" can only mean a place in that same file (SKILL_ONLY_ANCHORS in
// tests/helpers/skill-refs.mjs lists the shapes that point into SKILL.md).
describe("deep-review references never point up or down into SKILL.md (W4-T1 P4)", () => {
	it("has no stale above/below pointer", () => {
		expect(staleDirections("deep-review")).toEqual([]);
	});

	it.each([
		"use the Dependencies prompt defined in Step 3 below, dispatch here.",
		"line 1 of the Metadata block above.",
		"(the Wave-2 isolation rule below: raw dumps cause silent quality collapse)",
		"present the Fix step as the stop below, not as a new round.",
		"section-omission rules live inline in SKILL.md.",
	])("catches the old wording: %s", (line) => {
		expect(SKILL_ONLY_ANCHORS.some((re) => re.test(line))).toBe(true);
	});

	it("lets a §section of the same file be above or below", () => {
		const own = headingsOf("deep-review", "references/discovery-map.md");
		const [m] = "per §Project standards below".matchAll(SECTION_DIRECTION);
		expect(own.some((h) => m[1].startsWith(h))).toBe(true);
		const [x] = "per §Claim verifier below".matchAll(SECTION_DIRECTION);
		expect(own.some((h) => x[1].startsWith(h))).toBe(false);
	});
});
