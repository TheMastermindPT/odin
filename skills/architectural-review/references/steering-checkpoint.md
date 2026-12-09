<!-- Read by architectural-review SKILL.md at Step 5c on every band, including when `warrant.mjs` is unavailable. Each section holds text moved verbatim from SKILL.md. Do not reword. -->

# Steering checkpoint

## Steering bands (Step 5c)

The decision to run the expensive cross-cutting wave is driven by the **full deterministic seed surface**, not just the Wave-1 structural findings. This closes a real blind spot: a target can be structurally clean (no god-files, cohesive, no dup) yet carry genuine fragmentation, dead code, scattered writes, feature-envy, or swallowed failure paths that only the cross-cutting lenses find — and the old structural-only gate would skip right past it. (Verified on a real project: `lib/generation/adaptive-context` — 17 files, G=0 Lc=0 D=0, structurally silent — nonetheless has a real feature-envy finding the old gate skipped.)

- **`skip`** (nothing warranted — no cross-cutting seed AND no structural finding) — auto-skip Wave 2 + verify gate + full sweeper; go straight to the per-layer 10-dim sweep (Step 7). Record "Wave 2 skipped — warrant 0" and the per-lens vector in the artifact. **No prompt.**
- **`selective`** (1–3 lenses warranted, < 100 files, not pre-1.0) — auto-run Step 5d on **exactly `selectiveWave2`** — the live cross-cutting lenses plus the always-on M, L, and Sec. The dead seed-driven lenses are skipped (e.g. no A agent dispatched when nothing is dead). Record the vector + which lenses ran. **No prompt** — it is cheap and targeted.
- **`full`** (`prompt: true` — ≥ 4 lenses warranted, or ≥ 100 files, or pre-1.0) — the expensive path, and the ONLY band that stops for input. Present the warrant via `ask_user_question`:

  "Warrant: {liveLenses, each with its seed count}. {file_count} files. {reason}. Run the full Wave 2 (up to 10 lenses; P db-gated)?" Header "Wave 2". Options:
  - **"Run full Wave 2 (Recommended)"** — execute Step 5d on the full band set (all ten; P only when db write-sites exist).
  - **"Narrow scope"** — run Wave 2 only on files touched by Wave 1 findings + their direct consumers (from integration-scanner). The orchestrator computes the restricted file set and passes it to each lens.
  - **"Pause — I'll fix findings first"** — STOP. Print "Review paused. Re-run /odin:architectural-review after fixing findings." and stop.

The warrant never overrides a developer choice — on the `full` band the developer still decides full / narrow / pause. It removes the reflexive prompt on the cheap bands and makes the skip decision **evidence-based**: it sees the cross-cutting seeds the old structural proxy could not.

**Fallback:** if `warrant.mjs` is unavailable (missing node, etc.), degrade to the structural heuristic — skip only when Wave 1 found 0–1 findings AND file_count < 100 AND not pre-1.0; otherwise run full — and note "warrant unavailable — structural heuristic" in the artifact.

## Warrant inputs (Step 5c)

Compute the warrant deterministically. `metrics_out.txt` and `semantic_out.txt` are the Step 2 outputs; `{knip_dead}` is the count of knip dead exports+types whose path is under the target (from the Step 2 knip run — omit the flag when knip was absent); `{owner_none}` is the count of System-Model entities with `owner: NONE` (Step 2.7):

It applies each lens's DEFECT PREDICATE — not raw row counts (`export-usage` and `write-sites` are dominated by non-defect rows; A is knip-primary) — and returns one JSON line: `band` (`skip` / `selective` / `full`), `liveLenses`, `selectiveWave2` (the exact Wave-2 lens set to dispatch), `prompt`, `reason`. Act on `band`:
