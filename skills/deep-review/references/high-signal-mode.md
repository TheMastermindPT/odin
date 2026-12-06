<!-- Read by deep-review SKILL.md only in high-signal mode (full depth): before the Wave-2 dispatch, and at Step 7 for hygiene records. Content moved verbatim from SKILL.md; apply as written, do not reword. -->

# High-signal mode

## Wave-2 changes (Step 3)

**High-signal mode** (Step 1.7, full depth only) changes this wave in three ways:
1. **Boundary lens** (experimental, only with `boundary=on`). Without the token, skip it and record `boundary lens: off (experimental until the W4 Part 2 evals calibrate its ranking; boundary=on runs it)` under `## Reconciliation Notes`. With it, run `node "${CLAUDE_PLUGIN_ROOT}/skills/deep-review/_helpers/boundary-pairs.mjs" --manifest "<changed_files_manifest>"` at the repository root. Read §Boundary lens in `references/gated-prompts.md` and dispatch one `diff-analyst` with it, given the Discovery Map, the manifest path and the `---boundary-pairs---` rows. It counts against `WAVE2_MAX_AGENTS`. Number its rows after the Quality rows, as `Q<n>`. A `---boundary-pairs-status--- broken:` line skips the lens: record it under `## Reconciliation Notes`, never as "no pairs". An `ok` status with no rows skips it as `boundary lens: no pairs`.
2. **Quality lenses report behavior defects only.** Add this line after the surfaces block of every Quality prompt: `High-signal mode: emit a row only for a behavior defect (wrong result, lost data, security, a broken documented workflow, a gate that can be bypassed). Leave convention, duplication, test-quality and doc-only items to the hygiene pass.`
3. **Hygiene pass.** Read §Hygiene pass in `references/gated-prompts.md` and dispatch one `diff-auditor` with it, given the Discovery Map and every ReviewPatch path. It keeps at most `HYGIENE_CAP` (15) rows (the `hygiene_cap:` line of `review-signal.mjs`). Number its rows after the boundary rows, as `Q<n>`. They stay out of Wave-3 and Step 5's promotion rules, and go to Step 6 like every finding (`references/severity-model.md`, Hygiene).

The boundary lens and the hygiene pass are the only Wave-2 agents not tied to one shard patch; like every Wave-2 agent, they get no Wave-1 output.

## Hygiene records (Step 7)

In high-signal mode, hygiene-pass records carry `section: "hygiene"` and severity `suggestion` or `discuss`; `renderReview` puts them under one `## Hygiene` section after the severity sections, and the store rejects a hygiene record at a higher tier.
