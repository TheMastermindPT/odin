// tests/w4b-prose.test.mjs — slice W4b item B: the deep-review prose names high-signal
// mode, its limits, the boundary lens, the hygiene pass and the side-claim rule, so a
// later edit cannot drop them silently.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	HIGH_SIGNAL_FILES,
	HIGH_SIGNAL_LINES,
	HYGIENE_CAP,
} from "../skills/deep-review/_helpers/review-signal.mjs";
import { pointerTo } from "./helpers/deep-review-refs.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const raw = (path) => readFileSync(join(ROOT, path), "utf-8");
const joined = (path) => raw(path).replace(/\s+/g, " ");

const SKILL = "skills/deep-review/SKILL.md";
const SEVERITY = "skills/deep-review/references/severity-model.md";
const PROMPTS = "skills/deep-review/references/gated-prompts.md";
const TEMPLATE = "skills/deep-review/templates/review.md";
// W4-T1 A: blocks moved verbatim out of SKILL.md; SKILL.md points at each section.
const SCOPE = "skills/deep-review/references/scope-and-lanes.md";
const HIGH = "skills/deep-review/references/high-signal-mode.md";
const CORE = "skills/deep-review/references/core-prompts.md";

describe("W4b prose pins", () => {
	it("the argument hint and the usage line name the signal token", () => {
		const hint = raw(SKILL)
			.split(/\r?\n/)
			.find((line) => line.startsWith("argument-hint:"));
		expect(hint).toContain("[signal=high|normal]");
		expect(joined(SKILL)).toMatch(
			pointerTo("scope-and-lanes.md", "Argument tokens"),
		);
		expect(joined(SCOPE)).toMatch(
			/An optional `signal=high` or `signal=normal` token, removed the same way, turns high-signal mode on or off at Step 1\.7/,
		);
	});

	it("the boundary lens is opt-in and experimental, like peers=on", () => {
		const hint = raw(SKILL)
			.split(/\r?\n/)
			.find((line) => line.startsWith("argument-hint:"));
		expect(hint).toContain("[boundary=on]");
		expect(joined(SCOPE)).toMatch(
			/An optional `boundary=on` token, removed the same way, turns on the experimental boundary lens in high-signal mode/,
		);
		expect(joined(SKILL)).toMatch(
			/In high-signal mode, read `references\/high-signal-mode\.md` §Wave-2 changes before dispatching Wave-2/,
		);
		const text = joined(HIGH);
		expect(text).toContain(
			"`boundary lens: off (experimental until the W4 Part 2 evals calibrate its ranking; boundary=on runs it)`",
		);
		expect(text).toMatch(
			/\*\*Boundary lens\*\* \(experimental, only with `boundary=on`\)\./,
		);
		expect(joined(PROMPTS)).toMatch(
			/## Boundary lens \(Wave-2, gate: high-signal mode, `boundary=on` and at least one boundary pair; experimental; agent: `diff-analyst`\)/,
		);
	});

	it("Step 1.7 chooses the mode through the one owner of its limits (the whole item)", () => {
		// W4-T1 A: the item keeps its helper call and points at the rest, moved verbatim.
		const item = raw(SKILL)
			.split(/\r?\n/)
			.find((line) => line.startsWith("7. **Set the signal mode.**"));
		expect(item).toBe(
			[
				'7. **Set the signal mode.** Run `node "${CLAUDE_PLUGIN_ROOT}/skills/deep-review/_helpers/review-signal.mjs" --manifest "<changed_files_manifest>" --depth <light|full>`, adding `--signal <value>` when a `signal=` token was passed.',
				"Then read `references/scope-and-lanes.md` §Signal mode rules.",
			].join(" "),
		);
		const rules = raw(SCOPE)
			.split(/\r?\n/)
			.find((line) => line.startsWith("At light depth, the mode is always"));
		expect(rules).toBe(
			[
				"At light depth, the mode is always `normal` with reason `light depth`, because high-signal behavior runs only at full depth.",
				`At full depth, a passed token wins; with none, high-signal mode turns on when the reviewable file count is over \`HIGH_SIGNAL_FILES\` (${HIGH_SIGNAL_FILES}) or the net changed lines are over \`HIGH_SIGNAL_LINES\` (${HIGH_SIGNAL_LINES}).`,
				"`review-signal.mjs` owns both limits; they are uncalibrated until the W4 Part 2 evals.",
				"A `signal: broken:` line means `normal`: record it under `## Reconciliation Notes`.",
				"Record the mode and its `reason:` there too, and pass it as `signal` to the Step 7 store init, which writes `signal: high|normal` to the frontmatter and the summary line.",
				"High-signal mode changes Step 3 only (behavior-only quality rows, the hygiene pass, and with `boundary=on` the boundary lens), and only at full depth; normal mode runs every step as written.",
				"Step 4b's side-claim rule applies in both modes.",
			].join(" "),
		);
	});

	it("Step 3 adds the boundary lens and the hygiene pass, and narrows the quality lens", () => {
		const text = joined(HIGH);
		expect(text).toContain(
			'node "${CLAUDE_PLUGIN_ROOT}/skills/deep-review/_helpers/boundary-pairs.mjs" --manifest "<changed_files_manifest>"',
		);
		expect(text).toMatch(/It counts against `WAVE2_MAX_AGENTS`/);
		expect(text).toMatch(
			/A `---boundary-pairs-status--- broken:` line skips the lens: record it under `## Reconciliation Notes`, never as "no pairs"/,
		);
		expect(text).toContain(
			"High-signal mode: emit a row only for a behavior defect (wrong result, lost data, security, a broken documented workflow, a gate that can be bypassed).",
		);
		expect(text).toContain(
			`It keeps at most \`HYGIENE_CAP\` (${HYGIENE_CAP}) rows`,
		);
	});

	it("the gated prompts hold the boundary lens surfaces and the hygiene pass", () => {
		const text = joined(PROMPTS);
		for (const surface of [
			"B1 reader-sees-writer: does every reader of the anchor see what every writer produces",
			"B2 update-keeps-gate: does every update path keep the invariant a gate checks",
			"B3 same-base: do both sides agree on the base, revision or checkout they read",
		])
			expect.soft(text).toContain(surface);
		expect(text).toMatch(
			/## Hygiene pass \(Wave-2, gate: high-signal mode; agent: `diff-auditor`\)/,
		);
		expect(text).toContain("Stop after {hygiene_cap} rows");
	});

	it("odin#30: the hygiene pass cites the source file:line and reports partial coverage", () => {
		const text = joined(PROMPTS);
		expect(text).toContain(
			"Citation rule: every row MUST cite the repository source `file:line` (compute the new-file line number from the patch's `+++ b/<file>` header and `@@ -a,b +c,d @@` hunk start line, counting context and `+` lines). Never cite a patch file path or patch line number.",
		);
		expect(text).toContain(
			"Coverage line: end your reply with `covered: <n>/<total> shards` (and if `<n> < <total>`, list only the unread patch filenames verbatim from the list above; never invent shard names).",
		);
	});

	it("Step 4b sends the sweeper's side-claims to the claim-verifier in both modes", () => {
		expect(joined(SKILL)).toMatch(
			pointerTo("core-prompts.md", "Interaction Sweep"),
		);
		expect(joined(CORE)).toMatch(
			/\*\*Side-claims \(both modes\)\.\*\* A new defect claim in the sweeper's reply outside an `IX` block \(a side-claim\) is never dropped/,
		);
		expect(joined(CORE)).toMatch(
			/pass it to Step 6's `claim-verifier` as a candidate/,
		);
	});

	it("Step 7 stores hygiene rows in their own section and records the mode", () => {
		expect(joined(SKILL)).toMatch(
			pointerTo("high-signal-mode.md", "Hygiene records"),
		);
		const text = joined(HIGH);
		expect(text).toMatch(
			/hygiene-pass records carry `section: "hygiene"` and severity `suggestion` or `discuss`; `renderReview` puts them under one `## Hygiene` section after the severity sections/,
		);
		expect(raw(TEMPLATE)).toMatch(/^signal: \{high \| normal\}$/m);
	});

	it("the severity model caps hygiene rows at 🔵 and at HYGIENE_CAP", () => {
		expect(joined(SEVERITY)).toContain(
			`**Hygiene** (high-signal mode only): convention, R2 duplication, test quality and doc-only items from the one hygiene pass: 🔵 at most (💭 for a discussion item), never 🟡 or 🔴, and at most \`HYGIENE_CAP\` (${HYGIENE_CAP}) rows.`,
		);
	});
});
