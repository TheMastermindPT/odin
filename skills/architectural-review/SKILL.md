---
name: architectural-review
description: Run a deep, anti-slop architecture review of a module or path — quantify structural health, ingest the repo's own linters as ground truth, build a top-down entity/data-flow model, then run the slop lenses linters miss (semantic duplication, concept fragmentation, god-files, dead abstractions, test theater, boundary erosion, module security, missing abstraction, state-ownership, temporal coupling, low-cohesion, feature-envy, failure propagation, persistence health), verify every finding before triage, and write a phased polish plan to .odin/artifacts/architecture-reviews/. Use this whenever the user wants an architecture review, an anti-slop or code-health sweep of a module, a pre-1.0 hardening pass, or a post-refactor cleanup — even if they don't use the words "architectural review". Language-agnostic.
argument-hint: "[target path: file, directory, or module — empty auto-picks the densest source root] [peers=on]"
shell-timeout: 10
contract:
  produces:
    kind: produces
    meta:
      artifactKind: architecture-review
    data:
      type: object
      required: [phases, layer_count]
      properties:
        status:
          enum: [in-progress, ready]
        layer_count:
          type: integer
          minimum: 1
        phases:
          type: array
          minItems: 1
          maxItems: 32
          items:
            type: object
            required: [n, title]
            properties:
              n: { type: integer, minimum: 1 }
              title: { type: string }
              depends_on:
                type: array
                items: { type: integer, minimum: 1 }
              blast_radius:
                enum: [internal, public-API, on-disk, cross-module]
              effort:
                enum: [S, M, L]
  consumes:
    meta:
      world: target-path
---

# Architectural Review

Conduct a deep, anti-slop architecture review of a target module as one living, design-consumable artifact: quantify structural health, ingest repo linters as ground truth, hunt judgment-level slop in two steered waves, verify every agent finding before triage, track drift against prior reviews, and synthesize a phased polish plan. Synthesis is the load-bearing depth: Steps 6.5, 9.5, 10 and 11 connect isolated symptoms into the architectural decision that produced them and how they compound.

## Input

`$ARGUMENTS` — target path (file, directory, or module). Empty input auto-picks the densest source root (by LOC + churn) and confirms via a checkpoint. An optional `peers=on` token, removed before the target is read, turns on Wave 1's `peer-comparator` (the D pair check), which is off by default: the same token deep-review uses.

## Metadata

```!
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/skill-context.mjs" now git
```

Copy values verbatim (never reformat the timezone offset). `now.mjs` line 1 is `<iso>\t<slug>`.

## Flow

- **A. Measure & detect (Steps 1-6.5):** target -> metrics, linters, prior review, decisions, glossary -> System Model -> layers & rules -> skeleton + LikeC4 -> Wave 1 (G, Lc, D + sweeper) -> steering checkpoint -> Wave 2 (cross-cutting) -> verify gate -> full interaction sweep.
- **B. Per-layer review & triage (Step 7):** read -> 10-dim sweep -> merge -> triage -> persist -> tally.
- **C. Synthesize (Steps 8-13):** drift delta -> methodology -> clusters -> themes -> polish plan & gates -> present & chain -> follow-ups.

**References (progressive disclosure; read each at its pointer step, never earlier; paths resolve under `${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/`):** `references/metrics-blocks.md` (2.1) · `references/tool-ingestion.md` (2.2) · `references/standing-decisions.md` (Step 2.4; 6, 7.4) · `references/setup-and-model.md` (2.5, 2.7, 3, 4) · `references/likec4-model.md` (4.5, 11; gated) · `references/slop-map.md` (5a) · `references/core-prompts.md` (2.7, 5b, 5b2, 6, 6.5) · `references/steering-checkpoint.md` (5c, every band) · `references/wave2-lenses.md` (5d; gated) · `references/optional-modes.md` (6, 6.5, 7.4, 7.5, 8; cross-model gated) · `references/dimension-sweep.md` (7.2) · `references/triage-and-store.md` (6, 7.1, 7.3-7.6) · `references/drift-and-follow-ups.md` (8 when prior exists; 13) · `references/synthesis-and-plan.md` (6.5, 9, 9.5, 10, 11) · `references/drift-fingerprints.md` (superseded by `store diff`, never read).

## Steps

### Step 1: Identify the Target

1. **Argument is empty — auto-pick + confirm.** Run the metrics helper with no narrowing to rank source roots:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/metrics.mjs" "."
   ```

   The `size-outliers` + `churn-hotspots` blocks reveal the densest, most-churned areas. Propose the densest source root (typically the largest top-level source dir, e.g. `lib`, `src`, or a heavy submodule like `lib/generation`) via the `ask_user_question` tool: "What should I review?". Header: "Target". Options: "{densest root} (Recommended)"; "{second candidate}"; "Whole repo"; "Specify a path". Re-run with the chosen target.

2. **Argument is a path** — use it verbatim. Validate it exists with `ls` via the Bash tool; if missing, ask for a corrected path.

3. **Capture target context** into main context:
   - Read the target's manifest if one exists (`package.json`, `pom.xml`, `*.csproj`, `Cargo.toml`, `pyproject.toml`, `go.mod`, `build.gradle[.kts]`, `mix.exs`) — it names public exports, dependencies, ecosystem.
   - Read any `README.md` or architecture doc at the target root.
   - For a single file: read it FULLY (no limit/offset).

### Step 2: Metrics, Linter Ground-Truth, and Prior Review

1. **Run quantified metrics** on the resolved target:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/metrics.mjs" "<target>"
   ```

   Hold every block in main context as the authoritative severity anchors for the review. Read `references/metrics-blocks.md` NOW and interpret every block (including the single-file-target rule) per it.

2. **Probe + ingest external tools as ground truth** (read-only, portable, suggest-never-install). Run the capability probe:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/tool-probe.mjs" "<target>"
   ```

   It maps each tool to the **lens it sharpens** and classifies it `configured | installed-unconfigured | absent`, **without running or installing anything**. External tools (such as `depcruise`, `knip` via `npx`, and `jscpd`) run only with developer consent. Then Read `references/tool-ingestion.md` NOW (before running any external tool) and follow its read-only contract, per-tool ingestion, DB gates, degradation checkpoint, `## Tool Coverage` rule, deterministic ground-truth fold and per-lens precedence exactly.

   **These outputs are GROUND TRUTH; findings must NOT re-report them.** Route every absent, unconfigured or timed-out tool through the degradation checkpoint in `references/tool-ingestion.md` (never silently skip): on **Proceed**, record "{lens} running unaided" and continue; on **Pause**, stop until the user sets it up.

3. **Locate the prior review** for drift tracking. Dispatch the `artifacts-locator` agent:

   **Agent — artifacts-locator:** "Find the most recent prior review in `.odin/artifacts/architecture-reviews/` whose frontmatter `target:` equals or contains `{target}`. Return its path, date, and the list of its finding IDs with their `file:line` evidence and severity. If none exists, say so."

   Hold the result: it is the drift baseline (Step 8). None -> this run is a baseline review.

4. **Load standing decisions.** Read `references/standing-decisions.md` NOW and load the accepted `.odin/decisions/` entries per its Load section. Hold them: they feed the Slop Map row, the Step 6 suppression, and the Step 7.4 record offer.

5. **Load domain glossary (opt-in `GLOSSARY.md`).** Run `odin glossary`. Then read `references/setup-and-model.md` §Domain glossary and record and pass on its outcome exactly per it.

### Step 2.7: Build the System Model (top-down)

**Gate:** SKIP for a single-file target, or when `---co-change-groups---` is empty AND there are no db row-type / domain-contract files to seed entities — note "no system model (insufficient structure)" and proceed to Step 3. Otherwise dispatch ONE `entity-mapper`:

   Read `references/core-prompts.md` §Entity-mapper prompt now and send it verbatim with its seeds filled.

After the `entity-mapper` returns, read `references/setup-and-model.md` §System model usage and hold, carry and record the model per it.

### Step 3: Plan Layer Structure

Layers mirror dependency direction. Higher layers consume lower-layer vocabulary; the review walks from the public surface inward. When a System Model exists (Step 2.7), the layers are a **view** of it — group files by the entity/stage they serve rather than deriving structure from scratch.

1. **For non-trivial targets, categorize** — one agent plus one deterministic block:

   Read `references/setup-and-model.md` §Layer categorization now and send its `codebase-analyzer` prompt verbatim; it also names the dependency-direction source and its fallback.

   Wait for the responsibility agent before proceeding.

2. **Synthesize a layer proposal:** read `references/setup-and-model.md` §Layer proposal now and build the proposal per it.

   **Database layer performance enrichment (opt-in).** This runs only when `.odin/config.json` sets `architecture.postgres_stats_env`, the name of the environment variable that holds a Postgres connection URL. Read the name from the config, or from the `architecture db stats:` part of the `config` line `odin doctor` prints. It runs only on the target's schema or migration files: the files that define its tables, as the responsibility agent classified them. There are no fixed paths. With `<NAME>` the variable's name (never its value), query pg_stat_statements for runtime evidence on the tables these files define. First check that the variable is non-empty with `[ -n "$<NAME>" ]`. When it is empty or unset, record `DB runtime: unavailable` and do not run psql: given an empty URL, psql falls back to its default connection, which can be another database. Only when it is non-empty, run:
   ```bash
   psql "$<NAME>" -c "SELECT LEFT(query, 120), calls, ROUND(total_exec_time::numeric, 2) AS total_ms, shared_blks_read FROM pg_stat_statements WHERE query ~ 'table_name' ORDER BY total_exec_time DESC LIMIT 10;"
   ```
   When psql succeeds, read `references/setup-and-model.md` §DB runtime evidence and fold its rows per it. When `architecture.postgres_stats_env` is not set, record `DB runtime: not configured`. When it is set but psql or the DB fails (the variable missing from the environment included), record `DB runtime: unavailable`. The two are different, and neither blocks the review: the structural lenses remain the fallback.

3. **Layer-split checkpoint.** Use `ask_user_question`: "Proposed split: {N} top-level layers, {file count} files. L0 — {names/count}; L1 — ...; {sub-layers}. Approve?". Header: "Layers". Options: "Approve (Recommended)"; "Adjust split"; "Reduce scope"; "Specify manually". Loop until approved.

4. **Turn the approved layers into an executable check (layer-rules.mjs).** Until now the layer model only ORDERS the review; this step makes it VALIDATE the code. Write the approved structure to `<scratchpad>/layers.json` — an ordered array `[{ "name": "Layer 0 — {name}", "paths": ["{dir prefix}", ...] }, ...]`, Layer 0 first, sub-layers folded into their parent, cross-cutting-utility files omitted. Then:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/layer-rules.mjs" --layers=<scratchpad>/layers.json > <scratchpad>/layer-rules.dependency-cruiser.cjs
   ```

   Then read `references/setup-and-model.md` §Layer rules validation and run it on the generated config.

### Step 4: Create Skeleton Artifact

1. **Read the template** at `${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/templates/architecture-review.md` FULLY.

2. Read `references/setup-and-model.md` §Skeleton and path discipline now and apply all of it: the metadata, the frontmatter, System Model and Drift Delta skeleton fields, and the path rule for every cite.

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

### Step 4.5: Emit the LikeC4 Architecture Model (current state)

**Gate:** SKIP when Step 2.7 was gate-skipped (no System Model) — note "LikeC4 model: skipped (no system model)" and proceed. Otherwise read `references/likec4-model.md` NOW and follow it exactly: start with `references/likec4-model.md` §Current-state emission, which lists every step.

Emission is **additive and non-blocking**: on any CLI unavailability it degrades to a one-line note in the artifact — never a checkpoint, never a pause. The model gets its end-state overlay at Step 11.

### Step 5: Slop-Lens Wave (two-wave, context-isolated)

Detect judgment-level slop linters miss in two waves. **Wave 1** runs metric-gated structural lenses (G, Lc, D) plus a lightweight sweeper. Step 5c's **warrant-driven** steering checkpoint then decides from the full deterministic seed surface whether **Wave 2** (cross-cutting lenses C, A, T, L, Sec, M, S, Fe, Fp, P) skips, runs selectively, or asks the developer for full/narrow/pause.

#### 5a. Build the Slop Map (shared across both waves)

Read `references/slop-map.md` NOW and assemble the map exactly per its template — one row per Step-2 signal (metrics blocks, tool ground-truth incl. the mutation scope-line semantics, arch-lint AS-/OG- rows, CodeScene CS- rows), filled from the Step 2 outputs.

The **co-change pairs are the temporal-coupling (Tc) lens in full** — there is no Tc agent; the deterministic metric IS the lens. They ride in the Slop Map and are consumed by the full Interaction Sweep (Step 6.5).

**Context isolation (load-bearing):** each lens agent receives EXACTLY the Slop Map + its specific file list. Do NOT paste raw agent dumps or another lens's output into a lens prompt. Citation contract: every `file:line` MUST carry the verbatim line in backticks; omit any finding you cannot quote. Paths are **repo-relative from the repository root** (`lib/generation/adaptive-context/validation.ts:311`), never bare basenames (`validation.ts:311`) or target-relative fragments — real codebases have many files named `service.ts`/`types.ts`, so a shorthand cite cannot be grepped to one location and the verify gate treats it as broken. Quotes are **character-exact**: never paraphrase, never normalize punctuation (a dropped apostrophe makes the quote un-greppable); when a line is too long, truncate with a trailing `...` so downstream matchers know it is a prefix. Include these rules verbatim in every lens dispatch.

#### 5b. Wave 1 — Structural lenses (G, Lc, D)

Dispatch these three metric-gated lenses in a single multi-Agent message. Skip any whose metric block is empty (no godfile-candidates → skip G; no low-cohesion → skip Lc; no dup-candidates + no `---dup-families---` rows → skip D).

Before dispatching, read `references/core-prompts.md` §Wave-1 lens prompts and send each prompt verbatim with its placeholders filled, together with the D pair check and the `integration-scanner` it holds.

Wait for all Wave 1 agents. Collect their findings — these are structural findings (G, Lc, D) with provisional IDs, each keyed to a file and layer.

#### 5b2. Wave 1 Sweeper (lightweight, G+Lc+D only)

**Gate:** skip when fewer than 4 Wave 1 findings OR they span < 2 files. Otherwise dispatch ONE `interaction-sweeper`:

Read `references/core-prompts.md` §Wave-1 sweeper prompt now and send it verbatim with its placeholders filled; it also says where the sweeper's output goes.

#### 5c. Steering Checkpoint (warrant-driven)

Compute the warrant deterministically. `metrics_out.txt` and `semantic_out.txt` are the Step 2 outputs; `{knip_dead}` is the count of knip dead exports+types whose path is under the target (from the Step 2 knip run — omit the flag when knip was absent); `{owner_none}` is the count of System-Model entities with `owner: NONE` (Step 2.7):

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/warrant.mjs" \
  --files={file_count} --knip-dead={knip_dead} --owner-none={owner_none} \
  --semantic=semantic_out.txt {--pre10 if pre-1.0} \
  < metrics_out.txt
```

It applies each lens's DEFECT PREDICATE — not raw row counts (`export-usage` and `write-sites` are dominated by non-defect rows; A is knip-primary) — and returns one JSON line: `band` (`skip` / `selective` / `full`), `liveLenses`, `selectiveWave2` (the exact Wave-2 lens set to dispatch), `prompt`, `reason`. Act on `band`:

In short: `skip` skips Wave 2, the verify gate and the full sweeper and goes straight to Step 7, `selective` runs Step 5d on exactly `selectiveWave2`, and `full` is the only band that asks the developer. Read `references/steering-checkpoint.md` §Steering bands now, also when `warrant.mjs` is unavailable, and act on the band exactly per it.

#### 5d. Wave 2 — Cross-cutting lenses (C, A, T, L, Sec, M, S, Fe, Fp, P)

Read `references/wave2-lenses.md` NOW (only on a dispatching band — never when Wave 2 is skipped) and use its ten lens prompts verbatim for the selected subset, plus its `precedent-locator` dispatch in the same message.

Then apply `references/wave2-lenses.md` §Dispatch and collection: it says which lenses to send, what each receives, and how to collect their findings.

### Step 6: Verify Gate (anti-slop meta-guard)

The slop-wave findings are agent-generated and prone to confident-but-unread assertions — verify them before the developer ever sees them, so the review does not ship its own slop. Dispatch ONE `claim-verifier`:

Read `references/core-prompts.md` §Claim-verifier prompt now and send it verbatim with the candidate findings and ownership claims filled.

Then read `references/triage-and-store.md` §Applying Step-6 verdicts and apply every verdict, ownership correction and standing-decision suppression in it.

When `review.cross` is enabled in `.odin/config.json`, the developer asks for a second model, or a cross-model run was attempted (any outcome, including `unavailable`, `broken`, or `changes-required`), read `references/optional-modes.md` §Cross-model verify now to offer the pass and handle its outcome.

### Step 6.5: Full Interaction Sweep (re-join ALL waves)

**Gate:** SKIP only when fewer than 4 verified findings survived Step 6 OR they span fewer than 2 files — interactions need surface area. Otherwise dispatch ONE `interaction-sweeper`:

Read `references/core-prompts.md` §Interaction-sweeper prompt now and send it verbatim with the verified finding set and co-change pairs filled.

Then read `references/synthesis-and-plan.md` §Interaction compound provenance and collect, hold and record the returned `IX` compounds per it.

When `review.cross` is enabled in `.odin/config.json`, the developer asks for a second model, or a cross-model run was attempted (any outcome, including `unavailable`, `broken`, or `changes-required`), read `references/optional-modes.md` §Cross-model sweep now (unless Step 6.5 gate-skipped) to offer the pass and handle its outcome.

### Step 7: Per-Layer Review and Triage (Loop)

**For each layer (and sub-layer) in top-down order (L0, L0.1, L1, ...)**, run the sub-steps below. The `## Layer N` section fills progressively; the tally is the visible progress marker.

#### 7.1 Read Files
Read `references/triage-and-store.md` §Reading a layer at every layer and follow it: it covers batching, full reads and call-graph help.

#### 7.2 Dimension Sweep (10 dimensions)
Walk all ten across every file in the layer; hold candidates in memory (do NOT triage yet). These catch layer-local issues the slop lenses, which are file-targeted, do not. Read `references/dimension-sweep.md` at the FIRST layer (it applies to every layer) — it defines the ten dimensions and the exact candidate-list format (`L<layer>-<seq>`, lens `10dim`, Evidence, Quantified anchor, What/Why, provisional Severity / Effort / Blast radius / Class).

#### 7.3 Merge Verified Slop Findings (+ single-layer interactions)
Read `references/triage-and-store.md` §Merge into the layer now and apply it to this layer's candidates.

#### 7.4 Triage Each Candidate
Present each via `ask_user_question`: "L{X}-{YY} ({lens}) — {headline}. Evidence: `file:line` (`{quote}`). Anchor: {metric}. Why slop: {one sentence}. Pick an outcome.". Header: "L{X}-{YY}". Options: concrete action A; concrete action B; "Defer".
- Before the first triage call, read `references/triage-and-store.md` §Triage options and apply every rule in it.
- When `review.cross` is enabled in `.odin/config.json`, the developer asks for a second model, or a cross-model run was attempted (any outcome, including `unavailable`, `broken`, or `changes-required`), read `references/optional-modes.md` §Disputed findings in triage before triaging any `disputed` finding.

#### 7.5 Persist Each Triaged Finding
Persist through the findings store the instant an outcome is chosen — never hand-Edit inside the sentinel regions.

   Before the first `store add`, read `references/triage-and-store.md` §Finding JSON and build each finding as one object per its field list, field shapes, seam rule and complete example.

   Before the first `store add`, also read `references/triage-and-store.md` §Insert checks and rejections and apply it to every add. Then persist (heredoc keeps quotes/backticks intact):

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" add --artifact <artifact path> --root . <<'EOF'
   <the finding JSON — one object, verbatim>
   EOF
   ```

   After each `store add`, read `references/triage-and-store.md` §Verify verdicts and apply the finding's Step-6 verdict per it.

   When `review.cross` is enabled in `.odin/config.json`, the developer asks for a second model, or a cross-model run was attempted (any outcome, including `unavailable`, `broken`, or `changes-required`), read `references/optional-modes.md` §Cross-verify provenance before the first `store add`.

   To fix a persisted finding's text or evidence, read `references/triage-and-store.md` §Content-field patches.

#### 7.6 Tally
Read `references/triage-and-store.md` §Tally at every layer and every batch, then run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" render --artifact <artifact path> --layer <N> --tally
   ```

### Step 8: Drift Delta (content-hash fingerprints)

If Step 2 found no prior review: omit the Drift Delta section; the scorecard Composite already says "Baseline review".

Otherwise read `references/drift-and-follow-ups.md` §Drift delta now; it explains the fingerprint match, what `store diff` writes, and the model-drift line.

Run once, when a prior review exists:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" diff --artifact <artifact path> --prior <prior-review.json> --root .
```

**Re-verify Resolved rows at HEAD (STAYS an AR-skill dispatch).** After `store diff`, dispatch `claim-verifier` over `store.drift.resolved` to confirm each prior finding is genuinely fixed at HEAD — a falsely-claimed fix must not hide a regression. Then read `references/drift-and-follow-ups.md` §Resolved re-verify verdicts and act on every returned row per it.

When `review.cross` is enabled in `.odin/config.json`, the developer asks for a second model, or a cross-model run was attempted (any outcome, including `unavailable`, `broken`, or `changes-required`), read `references/optional-modes.md` §Cross-model drift re-verify before reporting any Resolved row as fixed.

### Step 9: Capture Emergent Methodology Principles

A principle surfaces when the developer reverses a finding with a generalizable reason, picks the same option type across independent triages, or articulates a future-review rule. Ask via `ask_user_question`: "Across {F} findings, did a methodology principle emerge worth naming?". Header: "Methodology". Options: "No new principle (Recommended if none articulated)"; "Capture one"; "Capture multiple". When the developer captures any, read `references/synthesis-and-plan.md` §Methodology principles and record them per it.

### Step 9.5: Cluster Discovery (set-arithmetic over the finding graph)

Cross-cut tags were hand-attached per finding at 7.5, so Step 10 can only surface clusters someone already labelled — un-anticipated clusters stay invisible. This step finds them. **No agent dispatch** — `store query --clusters` computes the store-intrinsic clustering inline over the persisted finding set:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" query --clusters --artifact <artifact path>
```

Then read `references/synthesis-and-plan.md` §Cluster discovery and apply it to the query output.

### Step 10: Synthesize Root-Caused Cross-Cutting Themes

Read `references/synthesis-and-plan.md` §Root-caused themes now and follow it in full, including its `ask_user_question` confirmation.

### Step 11: Consolidated Polish Plan + Risk Rollup

Phases are agent-driven (handed to `design` -> `implement`); size by signals design and implement act on (file count, finding count, blast-radius mix, coordination), never human-days.

1. **Topo-sort — deterministic, NO hand-derivation.** Run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" query --plan --artifact <artifact path>`. Read `references/synthesis-and-plan.md` §Plan query output for what its two blocks mean.
   Then read `references/synthesis-and-plan.md` §Polish plan and run its items 2 to 6 in order.

7. **Citation-path gate (deterministic, before the flip).** Run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/check-citations.mjs" <the artifact path> --root .`. Then read `references/synthesis-and-plan.md` §Citation-path gate and fix every cite it lists before the flip.

7b. **LikeC4 conformance gate (deterministic, before the flip — gated).** Mirrors the citation gate above (a second pre-finalize block). SKIP the whole step when Step 2.7 was gate-skipped (no System Model → no `.c4` model). Otherwise:
   - Read `references/synthesis-and-plan.md` §LikeC4 conformance gate now; it holds step (a), the end-state model update, and how to act on the gate's exit code.
   - **(b) Run the standalone conformance gate** over the updated model vs the Step-2 import graph:
     ```bash
     node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/likec4-conformance-gate.mjs" --model <export.json> --graph <depcruise.json> [--target <prefix>] --max-undocumented 0
     ```

8. **Confirm + flip status** via `ask_user_question` ("{N} phases ({F} findings, {Files} files). Approve?"; Approve / Adjust boundaries / Resequence / Other). On approve: rebuild the `phases:` frontmatter array from the `### Phase N — name` headings via Edit (one `{ n, title, depends_on, blast_radius, effort }` per heading, body order), then finalize through the store — never hand-Edit the flip:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" finalize --artifact <artifact path> --health-score <healthy|drifting|degraded> --root .
   ```

   Then read `references/synthesis-and-plan.md` §Finalize gates for what `store finalize` checks and writes, and resolve any failed gate it names before re-running.

### Step 12: Present and Chain

```
Architectural review written to:
`.odin/artifacts/architecture-reviews/{filename}.md`

Health:       {health_score} — {file_count} files, median {loc_median} LOC, {outlier_count} outliers
Slop:         {D} dup · {C} fragmentation · {G} god-file · {A} dead-abstraction · {T} test-theater · {L} leaky-boundary · {Sec} module-security · {M} missing-abstraction · {S} state-flow · {Lc} low-cohesion · {Fe} feature-envy · {Fp} failure-propagation · {Tc} hidden-coupling · {P} persistence
Synthesis:    {IX} interaction compounds · {clusters_discovered} clusters discovered · {themes} root-caused themes
Verification: {V} verified · {W} weakened · {F} falsified (dropped) · {VR} resolved · {VU} unverifiable · cross: {A} agreed, {D} disputed (omit cross when off)
Drift:        Resolved {R} · Regressed {Rg} · Still-open {S} · NEW {N} · Net Δ {+/-Δ}   (or "Baseline review")
Findings:     {F} reviewed — {A} accepted, {Rj} rejected, {D} deferred, {W} withdrawn
Plan:         {P} phases across {Files} files
Model:        {model-dir} — npx likec4 start "{model-dir}" (index = current · end-state · phase views)   (omit when no model emitted)

Fix these first:
1. {ID} — `file:line` — {headline}
2. {ID} — `file:line` — {headline}
3. {ID} — `file:line` — {headline}

The artifact is design-consumable per phase:
- `/odin:design .odin/artifacts/architecture-reviews/{filename}.md "Phase 1: {phase name}"` writes a feature folder, `.odin/artifacts/features/<slug>/`, with `intent.md` and the first slice file.
- Then `/odin:implement .odin/artifacts/features/<slug>/slices/<NN>-<id>.md` builds that slice.
- Repeat per phase.
- Recurring findings tagged `mechanizable` or classified `Still-open` / `Regressed` can graduate via `/odin:graduate <fp or finding ID>`.

> Tip: run `/clear` before each design invocation — chained skills work best with a clean context window.
```

### Step 13: Handle Follow-ups

1. Read `references/drift-and-follow-ups.md` §Follow-ups first; it holds the append-only rule, the narrow re-dispatch and when to re-invoke instead.
2. **Bump frontmatter** `last_updated` / `last_updated_by`; set `last_updated_note`. A follow-up edits the body of a stamped artifact, so re-stamp after the append: `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <artifact path> --stamp` — an unstamped follow-up reads as post-finalization tampering to the content-hash pin.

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
