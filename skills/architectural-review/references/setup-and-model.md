<!-- Read by architectural-review SKILL.md: Step 2.5 after `odin glossary`, Step 2.7 after the entity-mapper returns, Step 3 at layer categorization, layer proposal, DB runtime evidence and layer-rules validation, and Step 4 before the skeleton Write. Each section holds text moved verbatim from SKILL.md. Do not reword. -->

# Setup and the system model

## Target selection and context (Step 1)

1. **Argument is empty — auto-pick + confirm.** Run the metrics helper with no narrowing to rank source roots:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/metrics.mjs" "."
   ```

   The `size-outliers` + `churn-hotspots` blocks reveal the densest, most-churned areas. Propose the densest source root (typically the largest top-level source dir, e.g. `lib`, `src`, or a heavy submodule like `lib/generation`) via the `ask_user_question` tool: "What should I review?". Header: "Target". Options: "{densest root} (Recommended)"; "{second candidate}"; "Whole repo"; "Specify a path". Re-run with the chosen target.

3. **Capture target context** into main context:
   - Read the target's manifest if one exists (`package.json`, `pom.xml`, `*.csproj`, `Cargo.toml`, `pyproject.toml`, `go.mod`, `build.gradle[.kts]`, `mix.exs`) — it names public exports, dependencies, ecosystem.
   - Read any `README.md` or architecture doc at the target root.
   - For a single file: read it FULLY (no limit/offset).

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

   **Database layer performance enrichment (opt-in).** This runs only when `.odin/config.json` sets `architecture.postgres_stats_env`, the name of the environment variable that holds a Postgres connection URL. Read the name from the config, or from the `architecture db stats:` part of the `config` line `odin doctor` prints. It runs only on the target's schema or migration files: the files that define its tables, as the responsibility agent classified them. There are no fixed paths. With `<NAME>` the variable's name (never its value), query pg_stat_statements for runtime evidence on the tables these files define. First check that the variable is non-empty with `[ -n "$<NAME>" ]`. When it is empty or unset, record `DB runtime: unavailable` and do not run psql: given an empty URL, psql falls back to its default connection, which can be another database. Only when it is non-empty, run:
   ```bash
   psql "$<NAME>" -c "SELECT LEFT(query, 120), calls, ROUND(total_exec_time::numeric, 2) AS total_ms, shared_blks_read FROM pg_stat_statements WHERE query ~ 'table_name' ORDER BY total_exec_time DESC LIMIT 10;"
   ```
   When psql succeeds, read `references/setup-and-model.md` §DB runtime evidence and fold its rows per it. When `architecture.postgres_stats_env` is not set, record `DB runtime: not configured`. When it is set but psql or the DB fails (the variable missing from the environment included), record `DB runtime: unavailable`. The two are different, and neither blocks the review: the structural lenses remain the fallback.

   For each table in the target's schema layer, capture: top queries by total time, cache miss ratio (`shared_blks_read > 0`), and query frequency (`calls`). Fold into the Slop Map under a `## DB Runtime Evidence` row, one line per table with its most expensive query. This upgrades structural findings ("this table has no index") to 🔴 severity when pg_stat_statements shows the queries hitting it are already slow. Schema findings backed by runtime evidence outrank pure structural ones in the Risk Rollup.

## Layer rules validation (Step 3)

4. **Turn the approved layers into an executable check (layer-rules.mjs).** Until now the layer model only ORDERS the review; this step makes it VALIDATE the code. Write the approved structure to `<scratchpad>/layers.json` — an ordered array `[{ "name": "Layer 0 — {name}", "paths": ["{dir prefix}", ...] }, ...]`, Layer 0 first, sub-layers folded into their parent, cross-cutting-utility files omitted. Then:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/layer-rules.mjs" --layers=<scratchpad>/layers.json > <scratchpad>/layer-rules.dependency-cruiser.cjs
   ```

   Then read `references/setup-and-model.md` §Layer rules validation and run it on the generated config.

   Add one `--forbid="<owning-dir>-><forbidden-dir>"` per System-Model ownership boundary worth enforcing (e.g. the write path of an `owner: NONE` entity). When dependency-cruiser is runnable (`configured` OR `installed-unconfigured` — the generated file IS the config), validate from the repo root: `npx depcruise . --config <scratchpad>/layer-rules.dependency-cruiser.cjs --output-type json`, filter violations to the target, and fold each as a 🟡 L-row prefix `LM-` per `references/tool-ingestion.md` (layer-model breach: code contradicting the structure just approved — NOT a repo-rule breach). Keep the generated config — Step 11 offers it as a deliverable. Collision-safe by construction: the generated file lives in the scratchpad and is passed via `--config` explicitly, so the repo's own dependency-cruiser config (if any) is never read, appended to, or replaced by this run — it gets its own separate Step 2 scan. When dependency-cruiser is absent, skip silently (no degradation checkpoint; the layer model still frames the review).

## Skeleton and path discipline (Step 4)

2. **Determine metadata** from the Metadata block: filename `.odin/artifacts/architecture-reviews/<slug>_<target-kebab>.md` (`<slug>` from `now.mjs` line 1 field 2); `repository:` <- `repo:`; `branch:`/`commit:`/`author:` <- matching labels (fallbacks `no-branch`/`no-commit`/`unknown`); `date:`/`last_updated:` <- `<iso>` (offset verbatim).

   - **Frontmatter** with all template_version 2 fields. Fill `file_count`, `loc_*`, `entities`, and the **Health Scorecard** NOW from Step 2 metrics + linter summary (this is the quantified backbone, available before any finding). Set `prior_review` to the Step 2 path or `none`. Leave `severity`/`verification`/`drift`/`slop_by_lens` as zeros for now, and set frontmatter `health_score: pending` — the composite verdict is written only at the Step 11 ready-flip. An interrupted run must not leave a skeleton carrying a verdict ("healthy") computed before any lens ran; the Scorecard section holds the raw metrics in the meantime.
   - **System Model:** write the `## System Model` section from the Step 2.7 `entity-mapper` output (L0 table + per-entity L1/L2 with style-specific stage bullets). Omit only when Step 2.7 was gate-skipped.
   - **Drift Delta:** placeholder if a prior review exists, else omit the section (scorecard Composite notes "Baseline review").

Condensing is where paths die: shortening `lib/generation/plan-generation/service.ts:329` to `service.ts:329` makes the cite un-greppable in a repo with three `service.ts` files, and downstream verify/drift tooling treats it as broken. Compress prose, never paths.

3. **Write the skeleton** with the Write tool, `status: in-progress`:
   - **Methodology / Slop Inventory / themes / polish plan:** empty placeholders. The
     per-layer skeleton is emitted by the store, not hand-written: keep the template's empty
     `<!-- BEGIN store:layers -->`/`<!-- END store:layers -->` region in the skeleton Write, then
     after the layers are approved run
     `echo '{"target":"<target>","layers":[{"n":"0","name":"<name>"},...]}' | node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" init --artifact <path.md> --root .`
     — creates the sibling review.json envelope AND expands the `store:layers` region into one
     `## Layer N` section per layer, each with EMPTY store:findings / store:tally sentinel pairs
     (N = the layer number verbatim, sub-layers included; Step 7.5's store refuses to render into
     a skeleton missing them).

4. **All subsequent writes use the Edit tool** — EXCEPT the store-managed sentinel regions (finding blocks + tallies, written only by `store.mjs` at 7.5/7.6) and the Step-11 ready flip (`store finalize`). Never re-Write the whole file — the artifact is the durable checkpoint between sessions — and never hand-Edit between sentinel markers.

5. **Path discipline at write time (applies to EVERY section, every step).** Any `file:line` cite written into the artifact — finding rows, System Model stage cells, layer prose, IX evidence, phase plans, and especially CONDENSED or summarized agent output — carries the repo-relative path from the repository root.

## Review guidelines and notes

## Guidelines

1. **Quantified:** every severity cites a `metrics.mjs` number or linter ground-truth fact.
2. **Complementary:** never re-report ground-truth linter violations as your own findings.
3. **Grounded:** every finding carries `file:line` + a verbatim quote (citation contract).
4. **Verified:** agent-found slop passes Step 6 `claim-verifier` before human triage; `Falsified` drops.
5. **Top-down:** walk the facade (Layer 0) first, persistence last.
6. **Structural:** every checkpoint uses `ask_user_question` with concrete options, never open prose.
7. **Wise-decision lens:** deletion/dead-abstraction triage always offers a keep option; the developer judges abstraction value.

## Subagent Usage

Parallelize only distinct searches. Wave 1 lenses are context-isolated; Wave 2 lenses run cooperatively with Wave 1 findings and IX compounds; `interaction-sweeper` (5b2, 6.5) receives the full set to undo isolation.

## Important Notes

- **References are load-bearing:** read each `references/*.md` at its pointer step (see the References index after Flow), apply it verbatim (never paraphrase into a dispatch or artifact), and never read a gated reference when its gate did not fire (`likec4-model` requires a System Model; `wave2-lenses` requires a dispatching Wave-2 band; `optional-modes` requires cross-model review configured, requested or attempted; `drift-and-follow-ups` §Drift delta requires a prior review, while §Follow-ups applies to every follow-up), nor the superseded `drift-fingerprints`.
- **Never edit source files** during the review; the artifact is the product, and `design` / `implement` own code changes.
- **Portable linter ground truth:** detect scripts from the target manifest and degrade gracefully when absent; never assume repo-specific `npm run` names.
- **Frontmatter consistency:** use snake_case multi-word keys and preserve `verification`, `drift`, `slop_by_lens` (including `missing_abstraction`, `state_flow`, `temporal_coupling`, `low_cohesion`, `feature_envy`, `failure_propagation`), `interactions`, and `clusters_discovered` verbatim (`artifacts-locator` greps them).
