// tests/research-inline.test.mjs — W4-T2 C1: the anchors the W4-T2 contract
// says must stay inline in skills/research/SKILL.md, never only behind a
// pointer, and the load-bearing rules that moved, pinned where they live now.

import { describe, expect, it } from "vitest";
import { skillFile } from "./helpers/skill-refs.mjs";

const read = (rel) => skillFile("research", rel).replace(/\r\n/g, "\n");
const SKILL = read("SKILL.md");
const ROOT = '"${CLAUDE_PLUGIN_ROOT}/skills';

describe("research keeps its must-stay-inline anchors in SKILL.md", () => {
	it.each([
		// Step 1.2 chained discover handling
		"2. **Detect chained discover artifact:**",
		"`**Q (discover: <Decision title>): <Question text>**` followed by `A: <Chosen text>`",
		"Carry the FRD's Open Questions forward verbatim",
		// Step 1.2a lane handling
		"In the fast lane, dispatch one `codebase-analyzer` with 2–4 questions you write from the FRD's requirements and Recommended Approach, with no `scope-tracer` and no `precedent-locator`",
		"`broken FRD lane: <value>`",
		// Step 1.3 structural pre-sweep
		"3. **Structural pre-sweep (tool-gated), then dispatch the scope-tracer agent.**",
		"NEVER the raw `--json`/block dump. **No-raw-dump discipline",
		'subagent_type: "odin:scope-tracer",',
		// Step 2 fact-check, parallel dispatch, precedent sweep
		"**External tool facts are checked before dispatch.**",
		"Spawn analysis agents using the Agent tool. All agents run in parallel.",
		"**Group-scoped structural re-sweep (tool-gated):**",
		"**Precedent sweep (git-gated):**",
		"**Wait for ALL agents to complete** before proceeding.",
		// Step 3.2 grounded checkpoint, routed questions; Step 3.3 compiled scan
		"Ask ONE question at a time, waiting for the answer before the next.",
		// W4-T2 C1 prose: the line ends at the rule, with no dangling "Examples:"
		"   Every question MUST embed at least one `file:line` reference in the question text — not just in surrounding context.\n",
		"**CRITICAL**: Ask ONE question at a time.",
		"**Questions the project routes elsewhere.**",
		"3. **Present compiled scan** (under 30 lines):",
		// Step 4.1 lane confirmation
		"**Confirm the lane.**",
		// Step 5 next step
		"**Next step:** `/odin:design .odin/artifacts/research/{filename}.md`",
		"In the fast lane, the next step is `/odin:implement .odin/artifacts/research/{filename}.md` instead",
	])("holds %s", (anchor) => {
		expect(SKILL).toContain(anchor);
	});

	it.each([
		`node ${ROOT}/_shared/tool-probe.mjs" "."`,
		`node ${ROOT}/_shared/structural.mjs" --tool ast-grep`,
		`node ${ROOT}/_shared/lane.mjs" --paths <files> --slices <slice estimate>`,
		`node ${ROOT}/_shared/validate-artifact.mjs" <the research artifact path> --finalizing --stamp`,
		`node ${ROOT}/_shared/handoff.mjs" write --next`,
	])("holds the helper call %s", (call) => {
		expect(SKILL).toContain(call);
	});
});

describe("research's moved rules live in their reference, unweakened", () => {
	it.each([
		[
			"references/dispatch-and-followups.md",
			"For standalone questions (no grouping):",
		],
		["references/dispatch-and-followups.md", "For grouped questions:"],
		[
			"references/dispatch-and-followups.md",
			"Focus on DEPTH — trace the actual code, don't just locate it.",
		],
		[
			"references/dispatch-and-followups.md",
			"- **Append, never rewrite.** Edit the artifact to add a `## Follow-up Research {ISO 8601 timestamp}` section.",
		],
		[
			"references/dispatch-and-followups.md",
			`- **Re-stamp after the append.** A follow-up append changes the body, so the finalized \`content_hash:\` is now stale. After editing, re-run \`node ${ROOT}/_shared/validate-artifact.mjs" <the research artifact path> --finalizing --stamp\``,
		],
		[
			"references/checkpoint-questions.md",
			"- Questions without `file:line` — if you can't ground it in code, it's not a research question",
		],
		[
			"references/checkpoint-questions.md",
			"**Batching**: When you have 2-4 independent questions (answers don't depend on each other), you MAY batch them in a single `ask_user_question` call. Keep dependent questions sequential.",
		],
		[
			"templates/research.md",
			"lane: {fast | normal — the confirmed lane from Step 4.1}",
		],
		["templates/research.md", "## Precedents & Lessons"],
		["templates/research.md", "## Open Questions"],
	])("%s holds %s", (rel, text) => {
		expect(read(rel)).toContain(text);
	});

	it("keeps the template a bare document: frontmatter first, no fence", () => {
		const template = read("templates/research.md");
		expect(template.startsWith("---\ndate: ")).toBe(true);
		expect(template).not.toMatch(/^```/m);
		expect(template).toMatch(/^lane: /m);
		expect(template).toMatch(/^lane_reasons: /m);
	});
});
