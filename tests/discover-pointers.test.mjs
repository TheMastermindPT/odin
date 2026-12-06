// tests/discover-pointers.test.mjs — W4-T2 C2: discover moved its follow-up
// intent gaps, register levels, communication behaviors, response
// classification, FRD synthesis guide and publishing rules out of SKILL.md
// verbatim. Every context pointer in the discover corpus reaches what it
// names, each always-run rule sits behind an unconditional pointer, and no
// moved text points up or down into SKILL.md.

import { describe, expect, it } from "vitest";
import {
	pointersIn,
	pointerTo,
	resolvesExact as resolvesIn,
	skillCorpus,
	skillFile,
	staleDirections,
} from "./helpers/skill-refs.mjs";

const SKILL = skillFile("discover", "SKILL.md");
const POINTERS = skillCorpus("discover", { templates: true }).flatMap(
	pointersIn,
);
const resolves = (pointer) => resolvesIn("discover", pointer);

describe("discover pointer integrity (W4-T2 C2)", () => {
	it("finds the pointers it is meant to check", () => {
		expect(
			POINTERS.filter((p) => p.from === "SKILL.md").length,
		).toBeGreaterThanOrEqual(10);
	});

	it.each(
		POINTERS.map((p) => [
			`${p.from}:${p.line} -> ${p.folder}/${p.file}${p.section === null ? "" : ` §${p.section.slice(0, 40)}`}`,
			p,
		]),
	)("%s resolves", (_name, pointer) => {
		expect(resolves(pointer)).toBe(true);
	});

	// Each moved rule runs on every interview, so each pointer is
	// unconditional: its trigger is a point in the flow, never a condition.
	it.each([
		[
			"After the intent answer, read",
			"interview-guide.md",
			"Follow-up intent gaps",
		],
		["Now read", "interview-guide.md", "Register levels"],
		[
			"Before the first question in this loop, read",
			"interview-guide.md",
			"Communication behaviors",
		],
		[
			"Before classifying the first response, read",
			"interview-guide.md",
			"Response classification",
		],
		[
			"Before compiling the FRD, read",
			"synthesis-and-publishing.md",
			"FRD synthesis guide",
		],
		[
			"Before offering, read",
			"synthesis-and-publishing.md",
			"Issue tracker publishing",
		],
	])("front-loads %s, pointing at %s §%s", (trigger, file, section) => {
		expect(SKILL).toMatch(pointerTo(file, section));
		const line = SKILL.split(/\r?\n/).find((l) =>
			pointerTo(file, section).test(l),
		);
		expect(line.indexOf(trigger)).toBeGreaterThan(-1);
		expect(line.indexOf(trigger)).toBeLessThan(line.indexOf("references/"));
		const hit = POINTERS.filter(
			(p) =>
				p.from === "SKILL.md" &&
				p.file === file &&
				p.section?.startsWith(section),
		);
		expect(hit.length).toBeGreaterThan(0);
		expect(hit.every(resolves)).toBe(true);
	});

	it("reads the register levels only after the intent answer", () => {
		const after = SKILL.indexOf(
			"After the intent answer — never before it — read the developer's technical fluency",
		);
		const pointer = SKILL.search(
			pointerTo("interview-guide.md", "Register levels"),
		);
		const intent = SKILL.indexOf("### Step 2: Foundational Intent Question");
		expect(intent).toBeGreaterThan(-1);
		expect(after).toBeGreaterThan(intent);
		expect(pointer).toBeGreaterThan(after);
	});
});

describe("discover references never point up or down into SKILL.md (W4-T2 C2)", () => {
	it("has no stale above/below pointer", () => {
		expect(staleDirections("discover")).toEqual([]);
	});
});
