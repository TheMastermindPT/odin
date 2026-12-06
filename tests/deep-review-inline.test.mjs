// tests/deep-review-inline.test.mjs — W4-T1 T5: the anchors the W4-T1 brief says
// must stay inline in skills/deep-review/SKILL.md, never only behind a pointer.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const SKILL = readFileSync(
	new URL("../skills/deep-review/SKILL.md", import.meta.url),
	"utf8",
).replace(/\r\n/g, "\n");

const ROOT = '"${CLAUDE_PLUGIN_ROOT}/skills';

describe("deep-review keeps its must-stay-inline anchors in SKILL.md", () => {
	it.each([
		// Wave-2 context isolation and its paste ban
		"**Wave-2 context isolation (LOAD-BEARING — violations cause silent quality collapse)**: Each Wave-2 agent receives EXACTLY two things, nothing else: (1) the Discovery Map and (2) its resolved shard patch path.",
		"**DO NOT paste into Wave-2 prompts**, under any circumstance, even if the orchestrator has already received them:\n- raw integration-scanner output (the Discovery Map already summarises its auth/ref/wiring findings)\n- precedent-locator output\n- Dependencies lens output\n- CVE lens output\n- any prior Wave-2 or Wave-3 output from earlier runs in the same session",
		"**Self-check before dispatching Wave-2**",
		// the barriers
		"**Barrier**: Step 5 MUST NOT begin until the Precedents agent has returned",
		"First apply the **InScopeFiles pre-filter**",
		"**Do not skip this step** — claim verification runs in every lane",
		// the odin#33 anti-skip sentences
		"never substitute an inline orchestrator trace for cost or convenience",
		"at full depth, never substitute an inline orchestrator sweep for cost or convenience",
		// conventions
		"- **Citation contract** (every Wave-2+ agent, every step): every `file:line` citation MUST carry the literal line text in backticks",
		"- **Severity**: 🔴 fix before merge · 🟡 fix soon · 🔵 nice-to-have · 💭 discuss.",
		// W4-T1 P3: the summary's blocker count is the rendered one, which
		// leaves out `[subsumed-by]` findings
		"Review:       complete · Merge: {blocked | clear} · {B} blockers (from frontmatter blockers_count)",
		// W4-T1 P1: Spec Conformance runs at Step 2 whether or not an issue resolves
		"**Spec conformance (always run at Step 2):** Read `references/gated-prompts.md` §Spec Conformance",
		// the Important Notes invariant other skills rely on
		"Preserve severity emoji and frontmatter keys verbatim",
	])("holds %s", (anchor) => {
		expect(SKILL).toContain(anchor);
	});

	it.each([
		`node ${ROOT}/deep-review/_helpers/review-range.mjs" "<scope-spec>"`,
		`node ${ROOT}/deep-review/_helpers/assemble-review-patches.mjs" "<changed_files_manifest>"`,
		`node ${ROOT}/_shared/lane.mjs"`,
		`node ${ROOT}/deep-review/_helpers/review-signal.mjs" --manifest "<changed_files_manifest>" --depth <light|full>`,
		`node ${ROOT}/deep-review/_helpers/review-preflight.mjs" "."`,
		`node ${ROOT}/_shared/store.mjs" init --review --artifact <review.md> --root . < <review-init.json>`,
		`node ${ROOT}/_shared/store.mjs" add-many --artifact <review.md> --root . < <findings.json>`,
		`node ${ROOT}/_shared/store.mjs" diff --artifact <review.md> --prior <PriorReview> --root .`,
		`node ${ROOT}/_shared/store.mjs" render --review --artifact <review.md> --root .`,
		`node ${ROOT}/_shared/store.mjs" update --artifact <review.md> --root .`,
		`node ${ROOT}/_shared/check-citations.mjs" <review.md> --root .`,
		`node ${ROOT}/_shared/handoff.mjs" write --next`,
	])("holds the helper call %s", (call) => {
		expect(SKILL).toContain(call);
	});

	it("keeps the frontmatter contract block", () => {
		expect(SKILL).toMatch(
			/^contract:\n {2}produces:\n {4}kind: produces\n[\s\S]*?required: \[blockers_count\][\s\S]*?blockers_count:\n {10}type: integer\n {10}minimum: 0\n {2}consumes:/m,
		);
	});
});
