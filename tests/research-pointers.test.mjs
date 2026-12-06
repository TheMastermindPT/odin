// tests/research-pointers.test.mjs — W4-T2 C1: research moved its prompt
// templates, checkpoint examples, follow-up rules and document template out of
// SKILL.md verbatim. Every context pointer in the research corpus reaches what
// it names, each moved block sits behind a pointer that fires on its trigger,
// and no moved text points up or down into SKILL.md.

import { describe, expect, it } from "vitest";
import {
	pointersIn,
	pointerTo,
	resolvesExact as resolvesIn,
	skillCorpus,
	skillFile,
	staleDirections,
} from "./helpers/skill-refs.mjs";

const SKILL = skillFile("research", "SKILL.md");
const POINTERS = skillCorpus("research", { templates: true }).flatMap(
	pointersIn,
);
const resolves = (pointer) => resolvesIn("research", pointer);

describe("research pointer integrity (W4-T2 C1)", () => {
	it("finds the pointers it is meant to check", () => {
		expect(
			POINTERS.filter((p) => p.from === "SKILL.md").length,
		).toBeGreaterThanOrEqual(8);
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
		["dispatch-and-followups.md", "Analysis agent prompts"],
		["dispatch-and-followups.md", "Follow-up handling"],
		["checkpoint-questions.md", "Examples and anti-patterns"],
		["checkpoint-questions.md", "Question patterns"],
		["checkpoint-questions.md", "Question format"],
	])("SKILL.md points at %s §%s, and it resolves", (file, section) => {
		expect(SKILL).toMatch(pointerTo(file, section));
		const hit = POINTERS.filter(
			(p) =>
				p.from === "SKILL.md" &&
				p.file === file &&
				p.section?.startsWith(section),
		);
		expect(hit.length).toBeGreaterThan(0);
		expect(hit.every(resolves)).toBe(true);
	});

	it("reads the document template at Step 4, never from memory", () => {
		expect(SKILL).toContain(
			"Read `templates/research.md` (relative to this skill folder) now",
		);
		expect(
			POINTERS.some(
				(p) =>
					p.from === "SKILL.md" &&
					p.folder === "templates" &&
					p.file === "research.md",
			),
		).toBe(true);
	});

	it.each([
		// every dispatch, standalone or grouped
		["Before each dispatch, read", "dispatch-and-followups.md"],
		// the checkpoint always asks, so the pointer is unconditional
		["Before the first checkpoint question, read", "checkpoint-questions.md"],
		// a routed answer is recorded as a Step 6 Follow-up, so it fires too
		[
			"When a follow-up or a routed answer arrives, read",
			"dispatch-and-followups.md",
		],
	])("front-loads the trigger %s", (trigger, file) => {
		const line = SKILL.split(/\r?\n/).find((l) => l.includes(trigger));
		expect(line).toBeDefined();
		expect(line).toContain(`\`references/${file}\``);
		expect(line.indexOf(trigger)).toBeLessThan(line.indexOf("references/"));
	});
});

describe("research references never point up or down into SKILL.md (W4-T2 C1)", () => {
	it("has no stale above/below pointer", () => {
		expect(staleDirections("research")).toEqual([]);
	});
});
