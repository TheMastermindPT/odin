// tests/discover-inline.test.mjs — W4-T2 C2: the anchors the W4-T2 contract
// says must stay inline in skills/discover/SKILL.md, never only behind a
// pointer, and the load-bearing rules that moved, pinned where they live now.

import { describe, expect, it } from "vitest";
import { skillFile } from "./helpers/skill-refs.mjs";

const read = (rel) => skillFile("discover", rel).replace(/\r\n/g, "\n");
const SKILL = read("SKILL.md");
const ROOT = '"${CLAUDE_PLUGIN_ROOT}/skills';

describe("discover keeps its must-stay-inline anchors in SKILL.md", () => {
	it.each([
		// Step 1 input and no-agent rule
		"**No agent dispatch in Step 1.** Only `Read` on user-named paths.",
		// Step 2 intent-first question
		"1. **Ask one open-ended `intent` question** via `ask_user_question`:",
		"- **No `(Recommended)` option.** The developer should generate the framing, not pick from a proposal.",
		"- **No `file:line` citations** — codebase has nothing to say about intent.",
		"3. **Follow-up intent questions** — ask only when the developer's answer to the first question leaves one of these gaps:",
		// Step 2.5 silent register read, after intent
		"After the intent answer — never before it — read the developer's technical fluency",
		"**Register never contaminates intent.**",
		// Step 3 probe cap
		"Cap: 2 agents per Step 3 invocation.",
		// Step 4 lazy tree and batch pre-resolution confirm
		"Lazy expansion — build only root + immediate children at this stage, not the full tree.",
		"3. **Batch-confirm pre-resolutions in a single `ask_user_question` call**",
		// Step 5 one at a time, dialectic shape, fast lane
		"- Ask ONE question at a time. Wait for the answer before asking the next.",
		"frame **dialectically**: name the tradeoff axis, not a winner.",
		'"optimizes <X>, loses <Y>"',
		"- **Fast lane.** In the fast lane, ask at most 3 questions in total, the intent question included",
		"3.5 **Communication behaviors — apply to every question in this loop (the two-way-understanding layer):**",
		"5. **Classify each response**:",
		// Step 5.5 teach-back, never a rubber-stamp
		"### Step 5.5: Teach-Back Consensus Checkpoint",
		"**This is NOT the banned rubber-stamp.**",
		'Never replace the teach-back with "all good?", and never skip it because the feature "seems clear".',
		// Step 6 runtime template read
		"Read `templates/frd.md` (relative to this skill folder) at runtime to confirm the section list and frontmatter shape",
		// Step 7 offer, next step
		"3. **Offer to publish to the issue tracker.** The FRD stays canonical; the issue is a pointer to it.",
		"**Next step:** `/odin:research .odin/artifacts/discover/<YYYY-MM-DD_HH-MM-SS>_<topic>.md`",
		// Important Notes that are not step restatements
		"- **Never write or edit source files**: This skill produces an artifact only.",
		"- **Fresh artifact every invocation**: Each `/odin:discover` call writes a NEW timestamp-distinct file.",
	])("holds %s", (anchor) => {
		expect(SKILL).toContain(anchor);
	});

	it.each([
		`node ${ROOT}/_shared/lane.mjs" --paths <files the probe names as likely to change> --slices <your slice estimate>`,
		`node ${ROOT}/_shared/validate-artifact.mjs" <the FRD path> --finalizing --stamp`,
		`node ${ROOT}/_shared/handoff.mjs" write --next`,
	])("holds the helper call %s", (call) => {
		expect(SKILL).toContain(call);
	});
});

describe("discover's moved rules live in their reference, unweakened", () => {
	it.each([
		["references/interview-guide.md", "- **Missing constraints.**"],
		["references/interview-guide.md", "- **Missing premise.**"],
		["references/interview-guide.md", "- **Missing urgency.**"],
		[
			"references/interview-guide.md",
			"**Record every disambiguated term for the Glossary (Step 6).**",
		],
		[
			"references/interview-guide.md",
			"- **`plain`** — the developer describes",
		],
		[
			"references/interview-guide.md",
			"- **`mixed`** — some domain/dev vocabulary",
		],
		[
			"references/interview-guide.md",
			"- **`technical`** — precise, fluent vocabulary",
		],
		[
			"references/interview-guide.md",
			"The Glossary is how the developer ends up understanding your language — never skip the log.",
		],
		[
			"references/interview-guide.md",
			"Low confidence is a reason to ask, never to silently pick a side.",
		],
		[
			"references/interview-guide.md",
			"- **Misunderstanding you detect (the reverse of a Correction)**:",
		],
		[
			"references/interview-guide.md",
			"- **Weak choice on merit (challenge once)**:",
		],
		[
			"references/interview-guide.md",
			'Related-but-unrequested observations ("X is also broken") go to **Suggested Follow-ups**',
		],
		["references/interview-guide.md", "- **Cross-cutting answer**"],
		[
			"references/synthesis-and-publishing.md",
			"- **Acceptance Criteria** — observable pass conditions a reviewer can check. Each MUST name a concrete command, output, or visible behavior",
		],
		[
			"references/synthesis-and-publishing.md",
			"- **Shared Understanding** — the teach-back outcome from Step 5.5",
		],
		[
			"references/synthesis-and-publishing.md",
			"`validate-artifact.mjs` rejects a value other than `fast` or `normal`",
		],
		[
			"references/synthesis-and-publishing.md",
			"Never publish without an explicit Publish.",
		],
		[
			"references/synthesis-and-publishing.md",
			"The FRD stays complete; never report an unpublished FRD as published.",
		],
	])("%s holds %s", (rel, text) => {
		expect(read(rel)).toContain(text);
	});
});
