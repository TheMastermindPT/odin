// tests/architectural-review-inline.test.mjs — W4-T2 C3: the anchors the W4-T2
// contract says must stay inline in skills/architectural-review/SKILL.md, never
// only behind a pointer: the ordered Steps 1-13 skeleton, every core helper call
// (and every fenced helper command pinned in skill-snippet-reasons.json),
// the Step 5a isolation rule and citation contract, the Step 5c warrant and its
// bands, the mandatory verifier and sweeper dispatches, and the closing gates.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { portable, skillShellSnippets } from "./helpers/skill-commands.mjs";
import { skillFile } from "./helpers/skill-refs.mjs";

const SKILL = skillFile("architectural-review", "SKILL.md").replace(
	/\r\n/g,
	"\n",
);
const ROOT = '"${CLAUDE_PLUGIN_ROOT}/skills';

const SNIPPETS = JSON.parse(
	readFileSync(
		new URL("./fixtures/skill-snippet-reasons.json", import.meta.url),
		"utf8",
	),
).filter((s) => s.file === "architectural-review/SKILL.md");

describe("architectural-review keeps its must-stay-inline anchors in SKILL.md", () => {
	it("keeps the ordered Steps 1-13 skeleton", () => {
		const steps = [
			"### Step 1: Identify the Target",
			"### Step 2: Metrics, Linter Ground-Truth, and Prior Review",
			"### Step 2.7: Build the System Model (top-down)",
			"### Step 3: Plan Layer Structure",
			"### Step 4: Create Skeleton Artifact",
			"### Step 4.5: Emit the LikeC4 Architecture Model (current state)",
			"### Step 5: Slop-Lens Wave (two-wave, context-isolated)",
			"#### 5a. Build the Slop Map (shared across both waves)",
			"#### 5b. Wave 1 — Structural lenses (G, Lc, D)",
			"#### 5b2. Wave 1 Sweeper (lightweight, G+Lc+D only)",
			"#### 5c. Steering Checkpoint (warrant-driven)",
			"#### 5d. Wave 2 — Cross-cutting lenses (C, A, T, L, Sec, M, S, Fe, Fp, P)",
			"### Step 6: Verify Gate (anti-slop meta-guard)",
			"### Step 6.5: Full Interaction Sweep (re-join ALL waves)",
			"### Step 7: Per-Layer Review and Triage (Loop)",
			"#### 7.1 Read Files",
			"#### 7.2 Dimension Sweep (10 dimensions)",
			"#### 7.3 Merge Verified Slop Findings (+ single-layer interactions)",
			"#### 7.4 Triage Each Candidate",
			"#### 7.5 Persist Each Triaged Finding",
			"#### 7.6 Tally",
			"### Step 8: Drift Delta (content-hash fingerprints)",
			"### Step 9: Capture Emergent Methodology Principles",
			"### Step 9.5: Cluster Discovery (set-arithmetic over the finding graph)",
			"### Step 10: Synthesize Root-Caused Cross-Cutting Themes",
			"### Step 11: Consolidated Polish Plan + Risk Rollup",
			"### Step 12: Present and Chain",
			"### Step 13: Handle Follow-ups",
		];
		const at = steps.map((s) => SKILL.indexOf(`\n${s}\n`));
		expect(at.every((i) => i > -1)).toBe(true);
		expect(at).toEqual([...at].sort((a, b) => a - b));
	});

	it.each(SNIPPETS.map((s) => [s.command.split("\n")[0].trim(), s.command]))(
		"keeps the fenced helper command %s",
		(_name, command) => {
			expect(SKILL).toContain(command);
		},
	);

	it.each([
		`node ${ROOT}/_shared/store.mjs" init --artifact <path.md> --root .`,
		`node ${ROOT}/_shared/store.mjs" query --plan --artifact <artifact path>`,
		`node ${ROOT}/_shared/check-citations.mjs" <the artifact path> --root .`,
		`node ${ROOT}/_shared/validate-artifact.mjs" <artifact path> --stamp`,
		`node ${ROOT}/_shared/tool-probe.mjs" "<target>"`,
	])("holds the helper call %s", (call) => {
		expect(SKILL).toContain(call);
	});

	it.each([
		// Step 5a load-bearing pointer (moved verbatim to references/slop-map.md)
		"**Context isolation & citation contract (load-bearing):** apply `references/slop-map.md` §Context isolation and citation contract verbatim in every lens dispatch.",
		// Step 2.2 consent (W4-T2 C3 pass 1, Tech Lead wording)
		"without running or installing anything**. External tools (such as `depcruise`, `knip` via `npx`, and `jscpd`) run only with developer consent. Then Read",
		// Step 2.3 deterministic prior lookup (Speedup 2)
		'Non-zero exit means corrupt frontmatter or unreadable review files (broken, never "no prior").',
		// Step 2.7 gate, Step 3 checkpoint, Step 4 template read and write rule
		"**Gate:** SKIP for a single-file target, or when `---co-change-groups---` is empty",
		"3. **Layer-split checkpoint.** Use `ask_user_question`:",
		"1. **Read the template** at `${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/templates/architecture-review.md` FULLY.",
		"4. **Edit-only updates & path discipline:** follow `references/setup-and-model.md` §Skeleton and path discipline for Edit-only updates (never hand-Edit inside store sentinels) and repo-relative `file:line` paths everywhere.",
		// Step 4.5 gate and its non-blocking rule
		"**Gate:** SKIP when Step 2.7 was gate-skipped (no System Model)",
		"Emission is **additive and non-blocking**",
		// Step 5b/5c deterministic warrant and one-line band summary
		"use its `wave1Run` / `wave1Skip` arrays to dispatch only live Wave-1 lenses (G, Lc, D) in a single multi-Agent message (never hand-count metric blocks).",
		"In short: `skip` skips Wave 2, the verify gate and the full sweeper and goes straight to Step 7, `selective` runs Step 5d on exactly `selectiveWave2`, and `full` is the only band that asks the developer.",
		"emits `wave1Run`/`wave1Skip` alongside Wave-2 `band` and `selectiveWave2`",
		// the mandatory verifier and sweeper
		"Dispatch ONE `claim-verifier`:",
		"**Gate:** SKIP only when fewer than 4 verified findings survived Step 6 OR they span fewer than 2 files — interactions need surface area. Otherwise dispatch ONE `interaction-sweeper`:",
		// Step 7.5 persistence rule
		"Persist through the findings store the instant an outcome is chosen — never hand-Edit inside the sentinel regions.",
		"Then persist (heredoc keeps quotes/backticks intact):",
		// Step 8 gate, diff and resolved re-verify
		"If Step 2 found no prior review: omit the Drift Delta section",
		"dispatch `claim-verifier` over `store.drift.resolved`",
		// Step 9 checkpoint
		'Ask via `ask_user_question`: "Across {F} findings, did a methodology principle emerge worth naming?"',
		// Step 11 closing gates
		"7. **Citation-path gate (deterministic, before the flip).**",
		"7b. **LikeC4 conformance gate (deterministic, before the flip, gated).**",
		"SKIP when Step 2.7 was gate-skipped (no System Model).",
		"8. **Confirm + flip status** via `ask_user_question`",
		// Step 12 presentation pointer
		"Read `references/synthesis-and-plan.md` §Presentation template now and present the review summary, top 3 fixes, and design/implement/graduate chain verbatim.",
		// Step 13 re-stamp
		"2. **Bump frontmatter** `last_updated` / `last_updated_by`",
	])("holds %s", (anchor) => {
		expect(SKILL).toContain(anchor);
	});
});

// W4-T2 T4: each pinned snippet row of architectural-review, in SKILL.md or a
// reference, still sits inside a shell fence of the file the row names.
describe("architectural-review's pinned helper snippets stay fenced", () => {
	const ROWS = JSON.parse(
		readFileSync(
			new URL("./fixtures/skill-snippet-reasons.json", import.meta.url),
			"utf8",
		),
	).filter((s) => s.file.startsWith("architectural-review/"));
	const FENCED = new Set(
		skillShellSnippets().map(
			(s) => `${s.file}\n${s.mode}\n${portable(s.command)}`,
		),
	);

	it("finds every architectural-review row", () => {
		expect(ROWS.length).toBe(19);
	});

	it.each(
		ROWS.map((r) => [`${r.file}: ${r.command.split("\n")[0].trim()}`, r]),
	)("%s", (_name, row) => {
		expect(FENCED.has(`${row.file}\n${row.mode}\n${row.command}`)).toBe(true);
	});
});

describe("architectural-review's moved rules live in their reference, unweakened", () => {
	it.each([
		[
			"references/core-prompts.md",
			"Return ONE row per finding: `FINDING <id> | <Verified|Weakened|Falsified|Resolved|Unverifiable> | <one-sentence justification citing file:line>`.",
		],
		[
			"references/core-prompts.md",
			"Citation contract applies. No new findings.",
		],
		[
			"references/core-prompts.md",
			"Per group, re-READ the cited code and emit only compounds grounded in >= 2 `file:line` facts from DIFFERENT files.",
		],
		[
			"references/core-prompts.md",
			"Emit only compounds with >= 2 file:line facts from DIFFERENT files.",
		],
		[
			"references/core-prompts.md",
			"**judge ownership per the style-specific rule**",
		],
		[
			"references/triage-and-store.md",
			"Pull in the Step 6 verified slop findings whose files belong to this layer.",
		],
		[
			"references/triage-and-store.md",
			"`dependsOn` must be present (may be `[]`)",
		],
		[
			"references/triage-and-store.md",
			"**Falsified → withdrawn (retire-not-delete)**",
		],
		[
			"references/triage-and-store.md",
			"Unknown patch keys are a hard error, never silently dropped.",
		],
		[
			"references/synthesis-and-plan.md",
			"**compound-risk promotion rule** (load-bearing)",
		],
		["references/synthesis-and-plan.md", "NEVER a replacement."],
		["references/synthesis-and-plan.md", "- **Root cause** (required)"],
		[
			"references/optional-modes.md",
			"Never silently drop or auto-upgrade a `disputed` finding at Step 6",
		],
		// W4-T2 C3 pass 2
		[
			"references/setup-and-model.md",
			"`broken` (exit 2 — dangling link, folder, or unreadable) records `glossary: broken (<summary>)` and continues without glossary terms (never silently treated as `none`).",
		],
		[
			"references/setup-and-model.md",
			"Return ONLY a two-column `file -> responsibility` table, no narrative sections.",
		],
		["references/setup-and-model.md", "fold each as a 🟡 L-row prefix `LM-`"],
		[
			"references/setup-and-model.md",
			"set frontmatter `health_score: pending`",
		],
		["references/setup-and-model.md", "Compress prose, never paths."],
		[
			"references/likec4-model.md",
			"run the `npx likec4 validate --json --no-layout` loop until `filteredErrors` is 0",
		],
		["references/steering-checkpoint.md", "- **`skip`** (nothing warranted"],
		[
			"references/steering-checkpoint.md",
			"- **`selective`** (1–3 lenses warranted, < 100 files, not pre-1.0)",
		],
		["references/steering-checkpoint.md", "- **`full`** (`prompt: true`"],
		[
			"references/steering-checkpoint.md",
			"**Fallback:** if `warrant.mjs` is unavailable",
		],
		[
			"references/wave2-lenses.md",
			"**M, L, and Sec always fire whenever Wave 2 runs**",
		],
		[
			"references/wave2-lenses.md",
			"**Dispatch only the lenses the checkpoint selected.**",
		],
		["references/triage-and-store.md", "Apply: **Falsified -> drop**"],
		[
			"references/triage-and-store.md",
			"every suppressed candidate is recorded, never silently dropped",
		],
		[
			"references/triage-and-store.md",
			"**Read files FULLY** (no limit/offset)",
		],
		[
			"references/triage-and-store.md",
			"Non-zero exit = rejected: fix the reported field and re-pipe — never bypass with a hand Edit.",
		],
		[
			"references/triage-and-store.md",
			"Batched layers: run `store render --tally` after each batch",
		],
		[
			"references/synthesis-and-plan.md",
			"Collect the returned `IX-<n>` compounds.",
		],
		[
			"references/synthesis-and-plan.md",
			"the Step-6 verifier does NOT re-run on compounds",
		],
		[
			"references/synthesis-and-plan.md",
			"Do NOT flip status while it fails — an ambiguous cite is as broken as a wrong line.",
		],
		[
			"references/synthesis-and-plan.md",
			"Exit 1 (undocumented edges exceed the threshold) BLOCKS the finalize",
		],
		[
			"references/synthesis-and-plan.md",
			"Non-zero exit names the failed gate; resolve and re-run.",
		],
		[
			"references/drift-and-follow-ups.md",
			"An `Unverifiable` row is reported to the developer with its settling run, never assumed fixed.",
		],
		[
			"references/drift-and-follow-ups.md",
			"Skip silently when either side lacks a model.",
		],
		["references/drift-and-follow-ups.md", "1. **Append, never rewrite.**"],
		// Block 4 PR-A: re-homed inline pins from SKILL.md, unweakened in their references
		[
			"references/slop-map.md",
			"**Context isolation (load-bearing):** each lens agent receives EXACTLY the Slop Map + its specific file list.",
		],
		[
			"references/slop-map.md",
			"Citation contract: every `file:line` MUST carry the verbatim line in backticks; omit any finding you cannot quote.",
		],
		[
			"references/slop-map.md",
			"Paths are **repo-relative from the repository root**",
		],
		["references/slop-map.md", "Quotes are **character-exact**"],
		[
			"references/slop-map.md",
			"Include these rules verbatim in every lens dispatch.",
		],
		[
			"references/setup-and-model.md",
			"4. **All subsequent writes use the Edit tool**",
		],
		[
			"references/setup-and-model.md",
			"5. **Path discipline at write time (applies to EVERY section, every step).** Any `file:line` cite written into the artifact",
		],
		[
			"references/steering-checkpoint.md",
			"returns one JSON line: `band` (`skip` / `selective` / `full`)",
		],
		[
			"references/drift-and-follow-ups.md",
			"Run once, when a prior review exists:",
		],
		[
			"references/drift-and-follow-ups.md",
			"**Re-verify Resolved rows at HEAD (STAYS an AR-skill dispatch).** After `store diff`, dispatch `claim-verifier` over `store.drift.resolved`",
		],
		["references/synthesis-and-plan.md", "Architectural review written to:"],
		["references/synthesis-and-plan.md", "Fix these first:"],
		[
			"references/synthesis-and-plan.md",
			"The artifact is design-consumable per phase:",
		],
	])("%s holds %s", (rel, text) => {
		expect(skillFile("architectural-review", rel)).toContain(text);
	});
});

// W4-T2 T2: the Step 2.1 and 2.2 lines the Tech Lead condensed, pinned whole:
// the metrics-blocks pointer, the tool-ingestion NOW pointer with the consent
// sentence, and the GROUND TRUTH line with its never-silently-skip rule.
describe("architectural-review's condensed Step 2 lines, exact", () => {
	it.each([
		[
			"metrics-blocks pointer",
			"   Hold every block in main context as the authoritative severity anchors for the review. Read `references/metrics-blocks.md` NOW and interpret every block (including the single-file-target rule) per it.",
		],
		[
			"tool-ingestion NOW pointer",
			"   It maps each tool to the **lens it sharpens** and classifies it `configured | installed-unconfigured | absent`, **without running or installing anything**. External tools (such as `depcruise`, `knip` via `npx`, and `jscpd`) run only with developer consent. Then Read `references/tool-ingestion.md` NOW (before running any external tool) and follow its read-only contract, per-tool ingestion, DB gates, degradation checkpoint, `## Tool Coverage` rule, deterministic ground-truth fold and per-lens precedence exactly.",
		],
		[
			"GROUND TRUTH line",
			'   **These outputs are GROUND TRUTH; findings must NOT re-report them.** Route every absent, unconfigured or timed-out tool through the degradation checkpoint in `references/tool-ingestion.md` (never silently skip): on **Proceed**, record "{lens} running unaided" and continue; on **Pause**, stop until the user sets it up.',
		],
	])("holds the %s as one whole line, once", (_name, line) => {
		expect(SKILL.split(`\n${line}\n`)).toHaveLength(2);
	});

	it("holds the consent sentence once, inside the tool-ingestion pointer line", () => {
		expect(
			SKILL.split(
				"External tools (such as `depcruise`, `knip` via `npx`, and `jscpd`) run only with developer consent.",
			),
		).toHaveLength(2);
	});
});
