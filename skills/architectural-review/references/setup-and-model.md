<!-- Read by architectural-review SKILL.md: Step 2.5 after `odin glossary`, Step 2.7 after the entity-mapper returns, Step 3 at layer categorization, layer proposal, DB runtime evidence and layer-rules validation, and Step 4 before the skeleton Write. Each section holds text moved verbatim from SKILL.md. Do not reword. -->

# Setup and the system model

## Domain glossary (Step 2.5)

Record its outcome in the Slop Map's `Domain glossary:` row and under `Ground truth ingested`: `built` carries the capped text (note `truncated` when set); `none` means no `GLOSSARY.md`; `empty` means an empty file (note the diagnostic, never say `none`); `broken` (exit 2 — dangling link, folder, or unreadable) records `glossary: broken (<summary>)` and continues without glossary terms (never silently treated as `none`). Pass the glossary text ONLY to Step 2.7 (`entity-mapper`) and Wave 2's `C` lens — never bloat the other lenses with it.

## System model usage (Step 2.7)

Before planning layers, build the top-down domain-entity / data-flow model the rest of the review reasons against. This inverts the default bottom-up flow: the model is the FRAME, the layers (Step 3) become a view of it, and findings later carry `(entity, stage)` coordinates.

Hold the returned model. It is written into the skeleton (Step 4) as the `## System Model` section and carried into:
- **Step 3** — layers are grouped as a *view* of the model's entities/stages.
- **Step 5** — each lens's Slop Map row gains the entity/stage its file belongs to (so findings can be tagged).
- **Steps 9.5 / 10 / 11** — entities are a cluster source, `owner: NONE` becomes a first-class theme, and entity-level compounds are promoted in the Risk Rollup.

Record the entity count in frontmatter `entities`. The model is descriptive (what the system IS) — the conformance check against a DECLARED architecture is separate and deterministic: when the repo carries a LikeC4 model, Step 2.2's `likec4-conformance.mjs` fold owns declared-vs-actual deviations as `C4-` ground truth.

## Layer categorization (Step 3)

   **Agent — codebase-analyzer:** "Map every source file in `{target}` to one responsibility bucket: facade/entry, type vocabulary, public API/DSL, command/dispatch/UI, configuration/loaders, validation, orchestration/runtime, sessions/I-O lifecycle, persistence/on-disk, cross-cutting utilities. Classify from each file's actual contents (Read / ctx tools) — filename shape alone misclassifies validation vs orchestration vs utilities. Return ONLY a two-column `file -> responsibility` table, no narrative sections."

   **Dependency direction — NO agent.** The Step 2.2 `stability.mjs` run already emitted `---module-order---` (modules grouped by Kahn level along the import graph: `level=0` = entry points nothing imports — the public surface and Layer-0 candidates; the highest level = deepest vocabulary) plus `---folder-instability---`. Read those blocks as the authoritative topo order. Only if NO graph was captured at Step 2.2 (depcruise AND madge both absent) fall back to a `codebase-analyzer` dispatch: "For `{target}`, identify the import dependency direction; return a topo-ordered list from entry points to deepest dependencies."

## Layer proposal (Step 3)

Group by responsibility (not file count); top-down by review direction (entry point = Layer 0, deepest concern = Layer N). Layers > ~10 files: propose sub-layers (3.1, 3.2, ...) by file-name cohesion. Aim for 3-10 top-level layers. Flag uncategorisable files as cross-cutting utility candidates. Map each metric outlier (size, churn, export-usage, test-density, dup-candidate) onto its layer so the slop-lens wave (Step 5) and the per-layer loop (Step 7) know where each signal lands.

## DB runtime evidence (Step 3)

   For each table in the target's schema layer, capture: top queries by total time, cache miss ratio (`shared_blks_read > 0`), and query frequency (`calls`). Fold into the Slop Map under a `## DB Runtime Evidence` row, one line per table with its most expensive query. This upgrades structural findings ("this table has no index") to 🔴 severity when pg_stat_statements shows the queries hitting it are already slow. Schema findings backed by runtime evidence outrank pure structural ones in the Risk Rollup.

## Layer rules validation (Step 3)

   Add one `--forbid="<owning-dir>-><forbidden-dir>"` per System-Model ownership boundary worth enforcing (e.g. the write path of an `owner: NONE` entity). When dependency-cruiser is runnable (`configured` OR `installed-unconfigured` — the generated file IS the config), validate from the repo root: `npx depcruise . --config <scratchpad>/layer-rules.dependency-cruiser.cjs --output-type json`, filter violations to the target, and fold each as a 🟡 L-row prefix `LM-` per `references/tool-ingestion.md` (layer-model breach: code contradicting the structure just approved — NOT a repo-rule breach). Keep the generated config — Step 11 offers it as a deliverable. Collision-safe by construction: the generated file lives in the scratchpad and is passed via `--config` explicitly, so the repo's own dependency-cruiser config (if any) is never read, appended to, or replaced by this run — it gets its own separate Step 2 scan. When dependency-cruiser is absent, skip silently (no degradation checkpoint; the layer model still frames the review).

## Skeleton and path discipline (Step 4)

2. **Determine metadata** from the Metadata block: filename `.odin/artifacts/architecture-reviews/<slug>_<target-kebab>.md` (`<slug>` from `now.mjs` line 1 field 2); `repository:` <- `repo:`; `branch:`/`commit:`/`author:` <- matching labels (fallbacks `no-branch`/`no-commit`/`unknown`); `date:`/`last_updated:` <- `<iso>` (offset verbatim).

   - **Frontmatter** with all template_version 2 fields. Fill `file_count`, `loc_*`, `entities`, and the **Health Scorecard** NOW from Step 2 metrics + linter summary (this is the quantified backbone, available before any finding). Set `prior_review` to the Step 2 path or `none`. Leave `severity`/`verification`/`drift`/`slop_by_lens` as zeros for now, and set frontmatter `health_score: pending` — the composite verdict is written only at the Step 11 ready-flip. An interrupted run must not leave a skeleton carrying a verdict ("healthy") computed before any lens ran; the Scorecard section holds the raw metrics in the meantime.
   - **System Model:** write the `## System Model` section from the Step 2.7 `entity-mapper` output (L0 table + per-entity L1/L2 with style-specific stage bullets). Omit only when Step 2.7 was gate-skipped.
   - **Drift Delta:** placeholder if a prior review exists, else omit the section (scorecard Composite notes "Baseline review").

Condensing is where paths die: shortening `lib/generation/plan-generation/service.ts:329` to `service.ts:329` makes the cite un-greppable in a repo with three `service.ts` files, and downstream verify/drift tooling treats it as broken. Compress prose, never paths.
