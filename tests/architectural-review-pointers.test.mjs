// tests/architectural-review-pointers.test.mjs — W4-T2 C3: architectural-review
// moved its dispatch prompts, cross-model paragraphs, triage and store prose and
// synthesis detail out of SKILL.md verbatim. Every context pointer in the corpus
// reaches what it names, each moved block sits behind a pointer that fires on its
// trigger, every cross-model pointer fires whenever cross-model review is
// configured, requested or attempted, and the References index lists every file.

import { describe, expect, it } from "vitest";
import {
	pointersIn,
	pointerTo,
	resolvesExact as resolvesIn,
	resolves as resolvesLoose,
	SKILL_ONLY_ANCHORS,
	skillCorpus,
	skillFile,
	skillMdNames,
	staleDirections,
} from "./helpers/skill-refs.mjs";

const SKILL = skillFile("architectural-review", "SKILL.md");
const POINTERS = skillCorpus("architectural-review", {
	templates: true,
}).flatMap(pointersIn);
const resolves = (pointer) => resolvesIn("architectural-review", pointer);

const CROSS_DEF =
	"**Cross-model trigger:** whenever `review.cross` is enabled in `.odin/config.json`, the developer asks for a second model, or a cross-model run was attempted (any outcome, including `unavailable`, `broken`, or `changes-required`), follow the `references/optional-modes.md` pointer at Steps 6, 6.5, 7.4, 7.5, and 8.";
const CROSS_TRIGGER = "When the **Cross-model trigger** fires";

describe("architectural-review pointer integrity (W4-T2 C3)", () => {
	it("finds the pointers it is meant to check", () => {
		expect(
			POINTERS.filter((p) => p.from === "SKILL.md").length,
		).toBeGreaterThan(25);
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
		["Read", "core-prompts.md", "Entity-mapper prompt"],
		["Read", "core-prompts.md", "Wave-1 sweeper prompt"],
		["Read", "core-prompts.md", "Claim-verifier prompt"],
		["Read", "core-prompts.md", "Interaction-sweeper prompt"],
		["Apply", "triage-and-store.md", "Merge into the layer"],
		[
			"Before the first triage call, apply",
			"triage-and-store.md",
			"Triage options",
		],
		[
			"Before the first `store add`, apply",
			"triage-and-store.md",
			"Finding JSON",
		],
		["After each `store add`, apply", "triage-and-store.md", "Verify verdicts"],
		[
			"To fix a persisted finding's text or evidence, apply",
			"triage-and-store.md",
			"Content-field patches",
		],
		["Then read", "synthesis-and-plan.md", "Cluster discovery"],
		["Read", "synthesis-and-plan.md", "Root-caused themes"],
		["Then read", "synthesis-and-plan.md", "Polish plan"],
		["Read", "synthesis-and-plan.md", "Presentation template"],
		["Read", "setup-and-model.md", "Review guidelines and notes"],
	])("front-loads %s, pointing at %s §%s", (trigger, file, section) => {
		const line = SKILL.split(/\r?\n/).find((l) =>
			pointerTo(file, section).test(l),
		);
		expect(line).toBeDefined();
		expect(line.trimStart().replace(/^- /, "").startsWith(trigger)).toBe(true);
		const hit = POINTERS.filter(
			(p) =>
				p.from === "SKILL.md" &&
				p.file === file &&
				p.section?.startsWith(section),
		);
		expect(hit.length).toBeGreaterThan(0);
		expect(hit.every(resolves)).toBe(true);
	});

	// W4-T2 C3 pass 2 + Block 4 PR-A: these pointers open a sentence mid-line
	// (after a kept part of a split line, or a list marker); the sentence starts with its trigger.
	it.each([
		[
			"1. **Argument is empty:** read",
			"setup-and-model.md",
			"Target selection and context",
		],
		[
			"3. **Capture target context:** read",
			"setup-and-model.md",
			"Target selection and context",
		],
		["Then read", "setup-and-model.md", "Domain glossary"],
		[
			"After the `entity-mapper` returns, read",
			"setup-and-model.md",
			"System model usage",
		],
		["Read", "setup-and-model.md", "Layer categorization"],
		[
			"**Synthesize a layer proposal:** read",
			"setup-and-model.md",
			"Layer proposal",
		],
		[
			"when `.odin/config.json` sets `architecture.postgres_stats_env`, read",
			"setup-and-model.md",
			"DB runtime evidence",
		],
		[
			"4. **Turn the approved layers into an executable check (`layer-rules.mjs`):** read",
			"setup-and-model.md",
			"Layer rules validation",
		],
		["2. Read", "setup-and-model.md", "Skeleton and path discipline"],
		[
			"follow it exactly: start with",
			"likec4-model.md",
			"Current-state emission",
		],
		[
			"**Context isolation & citation contract (load-bearing):** apply",
			"slop-map.md",
			"Context isolation and citation contract",
		],
		["Before dispatching, read", "core-prompts.md", "Wave-1 lens prompts"],
		["Read", "steering-checkpoint.md", "Steering bands"],
		["Then apply", "wave2-lenses.md", "Dispatch and collection"],
		["Then read", "synthesis-and-plan.md", "Interaction compound provenance"],
		["Apply", "triage-and-store.md", "Reading a layer"],
		[
			"Before the first `store add`, also apply",
			"triage-and-store.md",
			"Insert checks and rejections",
		],
		["Apply", "triage-and-store.md", "Tally"],
		["Otherwise read", "drift-and-follow-ups.md", "Drift delta"],
		["Then read", "drift-and-follow-ups.md", "Resolved re-verify verdicts"],
		[
			"When the developer captures any, read",
			"synthesis-and-plan.md",
			"Methodology principles",
		],
		["Read", "synthesis-and-plan.md", "Plan query output"],
		["Then read", "synthesis-and-plan.md", "Citation-path gate"],
		["Otherwise read", "synthesis-and-plan.md", "LikeC4 conformance gate"],
		["Then read", "synthesis-and-plan.md", "Finalize gates"],
		["1. Read", "drift-and-follow-ups.md", "Follow-ups"],
	])(
		"pass 2: %s opens the sentence pointing at %s §%s",
		(trigger, file, section) => {
			const lines = SKILL.split(/\r?\n/).filter((l) =>
				l.includes(`${trigger} \`references/${file}\` §${section}`),
			);
			expect(lines).toHaveLength(1);
			const hit = POINTERS.filter(
				(p) =>
					p.from === "SKILL.md" &&
					p.file === file &&
					p.section?.startsWith(section),
			);
			expect(hit.length).toBeGreaterThan(0);
			expect(hit.every(resolves)).toBe(true);
		},
	);

	// Speedup 1: Step 6 loads triage-and-store.md once unconditionally and applies §Applying Step-6 verdicts.
	it("Step 6 loads triage-and-store.md once and applies §Applying Step-6 verdicts", () => {
		const line =
			"Read `references/triage-and-store.md` once in full now (hold all sections through Step 7; re-read only if lost after compaction) and apply §Applying Step-6 verdicts.";
		expect(SKILL.split(/\r?\n/).filter((l) => l === line)).toHaveLength(1);
		const hit = POINTERS.filter(
			(p) =>
				p.from === "SKILL.md" &&
				p.file === "triage-and-store.md" &&
				p.section?.startsWith("Applying Step-6 verdicts"),
		);
		expect(hit).toHaveLength(1);
		expect(resolves(hit[0])).toBe(true);
	});

	// Mandatory behaviour moved in pass 2 sits behind pointers with no condition
	// of their own: the band wording, IX provenance, the tally and the
	// pre-finalize gates. "also when" only widens a pointer.
	it.each([
		["core-prompts.md", "Wave-1 lens prompts"],
		["steering-checkpoint.md", "Steering bands"],
		["slop-map.md", "Context isolation and citation contract"],
		["synthesis-and-plan.md", "Interaction compound provenance"],
		["triage-and-store.md", "Tally"],
		["synthesis-and-plan.md", "Citation-path gate"],
		["synthesis-and-plan.md", "LikeC4 conformance gate"],
		["synthesis-and-plan.md", "Finalize gates"],
		["synthesis-and-plan.md", "Presentation template"],
	])("the pointer to %s §%s is unconditional", (file, section) => {
		const line = SKILL.split(/\r?\n/).find((l) =>
			pointerTo(file, section).test(l),
		);
		expect(line).toBeDefined();
		const sentence = line
			.split(/(?<=[.:]) (?=[A-Z])/)
			.find((s) => s.includes(`\`references/${file}\` §${section}`));
		expect(sentence).toBeDefined();
		expect(sentence).not.toMatch(/\b(?:if|only|unless)\b|(?<!also )\bwhen\b/i);
	});

	it("defines the widened Cross-model trigger once in SKILL.md (X3)", () => {
		expect(SKILL.split(/\r?\n/).filter((l) => l === CROSS_DEF)).toHaveLength(1);
	});

	it.each([
		"Cross-model verify",
		"Cross-model sweep",
		"Disputed findings in triage",
		"Cross-verify provenance",
		"Cross-model drift re-verify",
	])(
		"the cross-model pointer to §%s fires on the shared Cross-model trigger",
		(section) => {
			const lines = SKILL.split(/\r?\n/).filter((l) =>
				pointerTo("optional-modes.md", section).test(l),
			);
			expect(lines).toHaveLength(1);
			expect(lines[0]).toContain(CROSS_TRIGGER);
		},
	);

	// W4-T2 round 1 P1 + Block 4 PR-A X3: Steps 6 and 6.5 read their cross
	// section now, to offer the pass, never at a moment that may not come.
	it.each([
		`${CROSS_TRIGGER}, read \`references/optional-modes.md\` §Cross-model verify now to offer the pass and handle its outcome.`,
		`${CROSS_TRIGGER} (unless Step 6.5 gate-skipped), read \`references/optional-modes.md\` §Cross-model sweep now to offer the pass and handle its outcome.`,
	])("P1: SKILL.md holds the whole line %s", (line) => {
		expect(SKILL.split(/\r?\n/).filter((l) => l === line)).toHaveLength(1);
		expect(SKILL).not.toContain("before merging any cross verdict");
		expect(SKILL).not.toContain("before any cross compound joins the report");
	});

	it("every optional-modes pointer in SKILL.md uses the shared Cross-model trigger", () => {
		const lines = SKILL.split(/\r?\n/).filter((l) =>
			l.includes("`references/optional-modes.md` §"),
		);
		expect(lines.length).toBe(5);
		for (const line of lines) expect(line).toContain(CROSS_TRIGGER);
	});

	it("the References index names every reference file", () => {
		const index = SKILL.split(/\r?\n/).find((l) =>
			l.startsWith("**References (progressive disclosure"),
		);
		expect(index).toBeDefined();
		for (const name of skillMdNames("architectural-review", "references"))
			expect(index).toContain(`\`references/${name}\``);
	});
});

// W4-T2 C3 pass 1: the two moved cross-model paragraphs that said the mandatory
// agent was "above" now name SKILL.md and its Step (Tech Lead wording).
describe("architectural-review references never point up or down into SKILL.md (W4-T2 C3)", () => {
	it("has no stale above/below pointer", () => {
		expect(staleDirections("architectural-review")).toEqual([]);
	});

	it.each([
		"Claude's `claim-verifier` in `SKILL.md` Step 6 stays mandatory; a second model is a cross-check, never a replacement.",
		"Claude's `interaction-sweeper` in `SKILL.md` Step 6.5 stays mandatory; its own compounds keep the Step 6.5 provenance rule.",
	])("optional-modes.md names where the mandatory agent lives: %s", (text) => {
		expect(
			skillFile("architectural-review", "references/optional-modes.md"),
		).toContain(text);
	});

	it.each([
		"Claude's `claim-verifier` above stays mandatory",
		"Claude's `interaction-sweeper` above stays mandatory",
	])("the old wording is caught: %s", (line) => {
		expect(SKILL_ONLY_ANCHORS.some((re) => re.test(line))).toBe(true);
	});
});

// W4-T2 T6: the pointer tests of the three skills W4-T2 split use the strict
// resolver. Each case below passes the loose `resolves` and fails the strict one.
describe("resolvesExact is stricter than resolves (W4-T2 T6)", () => {
	const at = (file, section) => ({
		folder: file === null ? null : "references",
		file,
		section,
	});
	it.each([
		[
			"a heading that is only a prefix of a longer word",
			at("triage-and-store.md", "Tallyx at every layer"),
		],
		[
			"a bold bullet label, not a `## ` heading",
			at("wave2-lenses.md", "A — Speculative generality / dead abstraction"),
		],
	])("rejects %s", (_name, pointer) => {
		expect(resolvesLoose("architectural-review", pointer)).toBe(true);
		expect(resolves(pointer)).toBe(false);
	});

	it("rejects a § with no target file, which pointersIn keeps with a null file", () => {
		const [orphan] = pointersIn({
			file: "SKILL.md",
			text: "Then read §Tally now.",
		});
		expect(orphan).toMatchObject({ file: null, section: "Tally now." });
		expect(resolvesLoose("architectural-review", orphan)).toBe(false);
		expect(resolves(orphan)).toBe(false);
	});

	it("accepts the exact heading, alone or followed by prose", () => {
		expect(resolves(at("triage-and-store.md", "Tally"))).toBe(true);
		expect(resolves(at("triage-and-store.md", "Tally at every layer"))).toBe(
			true,
		);
	});
});
