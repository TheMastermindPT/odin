<!-- Read by architectural-review SKILL.md: Step 8 when a prior review exists, and Step 13 on a follow-up. Each section holds text moved verbatim from SKILL.md. Do not reword. -->

# Drift delta and follow-ups

## Drift delta (Step 8)

Run once, when a prior review exists:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" diff --artifact <artifact path> --prior <prior-review.json> --root .
```

**Re-verify Resolved rows at HEAD (STAYS an AR-skill dispatch).** After `store diff`, dispatch `claim-verifier` over `store.drift.resolved` to confirm each prior finding is genuinely fixed at HEAD — a falsely-claimed fix must not hide a regression. Then read `references/drift-and-follow-ups.md` §Resolved re-verify verdicts and act on every returned row per it.

When a prior review exists, match its findings against this run's using **content-hash fingerprints** that survive file renames and line-number drift — unlike the old `path#symbol@lens` pattern which breaks when files move.

The drift computation is `store diff`, not a hand-Edit. Findings already carry stored fingerprints (computed at `store add`), so the store matches current vs prior on stored `fp` inline — the old 8a `fingerprint.mjs` recompute + count/no-null assertions are subsumed (fp validity is enforced at insert; a stored fp is never null).

`store diff` classifies each finding `Still-open` / `Regressed` / `NEW`, persists `baselineState` + `driftClass` on current findings, and writes the frontmatter `drift:` counts + the store-managed `store:drift` region (the 4-class table + NEW/Regressed/Resolved id lists). The `path#symbol@lens` fallback is retired — stored fingerprints are always present.

**Model drift (additive).** When BOTH this run and the prior review emitted LikeC4 models (`likec4_model` frontmatter on each), also compute the structural model diff per the "Model drift" section of `references/likec4-model.md` — one extra line in the Drift Delta, orchestrator set-arithmetic, no agent. Skip silently when either side lacks a model.

## Resolved re-verify verdicts (Step 8)

A `Resolved` row confirms the fix, and so does a `Falsified` row (the quoted defect is gone at HEAD). A `Verified` or `Weakened` row means the defect is still present, in full or narrower: that false-Resolved is re-added via `store add` (a Weakened one with its narrower claim; it then Regresses on the next diff). An `Unverifiable` row is reported to the developer with its settling run, never assumed fixed.

## Follow-ups (Step 13)

1. **Append, never rewrite.** Add a `## Follow-up Review {ISO 8601 timestamp}` section; prior content stays immutable. Retired (Falsified) IDs stay retired; new findings take new IDs.
2. **Bump frontmatter and re-stamp** per `SKILL.md` Step 13 item 2.
3. **Re-dispatch narrowly** — a single `codebase-analyzer` on the area in question (1-2 agents max). For a fresh measurement, re-run `metrics.mjs`.
4. **Re-invoke instead** when the target materially changed (new files, restructured layers): re-run `/odin:architectural-review` for a fresh artifact and a new Drift Delta against this one.
