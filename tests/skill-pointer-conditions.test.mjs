// tests/skill-pointer-conditions.test.mjs: W4-T2 T1. A pointer to mandatory text
// must fire every time: one hidden behind "if", "only", "unless" or "when" can be
// skipped, and the moved rule with it. Every `§` pointer line in the SKILL.md of the
// three skills W4-T2 split is checked: a line not listed below carries no condition
// word anywhere ("also when" only widens a pointer, so it is allowed). A listed line
// is either gated (its text was conditional before W4-T2 moved it) or a mandatory
// pointer whose wording needs a condition word for a stated reason. Every entry
// must still match its lines, so the list cannot go stale.

import { describe, expect, it } from "vitest";
import { skillFile } from "./helpers/skill-refs.mjs";

const CONDITION = /\b(?:if|only|unless)\b|(?<!\balso )\bwhen\b/i;

/** [pointer target as written on the line, lines it must match, kind, reason] */
const LISTED = {
	"architectural-review": [
		[
			"`references/setup-and-model.md` §DB runtime evidence",
			1,
			"gated",
			"the DB enrichment is opt-in (`architecture.postgres_stats_env`) and runs psql only when it is set",
		],
		[
			"`references/likec4-model.md` §Current-state emission",
			1,
			"gated",
			"Step 4.5 is skipped when Step 2.7 built no System Model",
		],
		[
			"`references/wave2-lenses.md` §Dispatch and collection",
			1,
			"gated",
			"Step 5d runs only on a dispatching band",
		],
		[
			"`references/optional-modes.md` §",
			5,
			"gated",
			"cross-model review runs only when configured, requested or attempted",
		],
		[
			"`references/drift-and-follow-ups.md` §Drift delta",
			1,
			"gated",
			"Step 8 runs the drift delta only when a prior review exists",
		],
		[
			"`references/synthesis-and-plan.md` §Methodology principles",
			1,
			"gated",
			"a principle is recorded only when the developer captures one",
		],
		[
			"`references/triage-and-store.md` once in full now",
			1,
			"mandatory",
			'"only if" is in the compaction re-read parenthetical; Step 6 reads triage-and-store once unconditionally',
		],
		[
			"`references/synthesis-and-plan.md` §LikeC4 conformance gate",
			1,
			"gated",
			"Step 11 item 7b is skipped when Step 2.7 built no System Model",
		],
		[
			"`references/setup-and-model.md` §Skeleton and path discipline for Edit-only",
			1,
			"mandatory",
			'"only" is in the hyphenated phrase "Edit-only updates", not a condition on reading the pointer',
		],
		[
			"`references/core-prompts.md` §Wave-1 lens prompts",
			1,
			"mandatory",
			'"if" and "only" belong to the preceding warrant sentence; the pointer sentence itself is unconditional',
		],
		[
			"`references/steering-checkpoint.md` §Steering bands",
			1,
			"mandatory",
			'"only" is in the kept band summary (`full` is the only band that asks); the pointer sentence itself is unconditional, checked in architectural-review-pointers',
		],
		[
			"`references/drift-and-follow-ups.md` §Follow-ups",
			1,
			"mandatory",
			'"when to re-invoke instead" names a rule the section holds, not a condition on reading it',
		],
		[
			"`drift-and-follow-ups` §Drift delta)",
			1,
			"gated",
			"the Guidelines And Notes line names the gated references (never read when gate did not fire)",
		],
	],
	research: [
		[
			"`references/dispatch-and-followups.md` §Analysis agent prompts.",
			1,
			"gated",
			"tool-gated on ast-grep/rg (the group-scoped structural re-sweep, round 1 P3b)",
		],
		[
			"`references/dispatch-and-followups.md` §Follow-up handling",
			1,
			"mandatory",
			'Step 6 is itself the event "a follow-up or a routed answer arrives"; the pointer fires every time that step runs',
		],
	],
	discover: [],
};

const pointerLines = (skill) =>
	skillFile(skill, "SKILL.md")
		.split(/\r?\n/)
		.map((text, i) => ({ line: i + 1, text }))
		.filter(({ text }) => text.includes("§"));

/** The listed entry covering a line, if any. */
const listedFor = (skill, text) =>
	LISTED[skill].find(([target]) => text.includes(target));

describe("pointers to mandatory text carry no condition (W4-T2 T1)", () => {
	const rows = Object.keys(LISTED).flatMap((skill) =>
		pointerLines(skill).map(({ line, text }) => [
			`${skill}:${line}`,
			skill,
			text,
		]),
	);

	it("finds the pointer lines of all three skills", () => {
		expect(rows.length).toBeGreaterThan(45);
	});

	it.each(rows)("%s", (_name, skill, text) => {
		if (listedFor(skill, text)) return;
		expect(text).not.toMatch(CONDITION);
	});

	it.each(
		Object.entries(LISTED).flatMap(([skill, entries]) =>
			entries.map(([target, count, kind, reason]) => [
				skill,
				target,
				count,
				kind,
				reason,
			]),
		),
	)("%s lists %s (%i line, %s): %s", (skill, target, count, kind) => {
		expect(["gated", "mandatory"]).toContain(kind);
		expect(
			pointerLines(skill).filter(({ text }) => text.includes(target)),
		).toHaveLength(count);
	});

	it.each([
		["Read `references/x.md` §Merge when X.", true],
		["If X, read `references/x.md` §Merge.", true],
		["Read `references/x.md` §Merge, only on Y.", true],
		["Read `references/x.md` §Merge unless Y.", true],
		["Read `references/x.md` §Merge now, also when Y fails.", false],
		["Then read `references/x.md` §Merge and apply it.", false],
		["Read `references/x.md` §Elsewhen notes.", false],
	])("the condition rule on %j is %s", (line, flagged) => {
		expect(CONDITION.test(line)).toBe(flagged);
	});
});
