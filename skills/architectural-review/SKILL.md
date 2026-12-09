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

**References (progressive disclosure; read each at its pointer step, never earlier; paths resolve under `${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/`):** `references/metrics-blocks.md` (2.1) · `references/tool-ingestion.md` (2.2) · `references/standing-decisions.md` (Step 2.4; 6, 7.4) · `references/setup-and-model.md` (1, 2.5, 2.7, 3, 4, Guidelines) · `references/likec4-model.md` (4.5, 11; gated) · `references/slop-map.md` (5a) · `references/core-prompts.md` (2.7, 5b, 5b2, 6, 6.5) · `references/steering-checkpoint.md` (5c, every band) · `references/wave2-lenses.md` (5d; gated) · `references/optional-modes.md` (6, 6.5, 7.4, 7.5, 8; cross-model gated) · `references/dimension-sweep.md` (7.2) · `references/triage-and-store.md` (6, 7.1, 7.3-7.6) · `references/drift-and-follow-ups.md` (8 when prior exists; 13) · `references/synthesis-and-plan.md` (6.5, 9, 9.5, 10, 11, 12) · `references/drift-fingerprints.md` (superseded by `store diff`, never read).

**Cross-model trigger:** whenever `review.cross` is enabled in `.odin/config.json`, the developer asks for a second model, or a cross-model run was attempted (any outcome, including `unavailable`, `broken`, or `changes-required`), follow the `references/optional-modes.md` pointer at Steps 6, 6.5, 7.4, 7.5, and 8.

## Steps

### Step 1: Identify the Target

1. **Argument is empty:** read `references/setup-and-model.md` §Target selection and context now to rank source roots and confirm the target.
2. **Argument is a path:** use it verbatim; validate it exists with `ls` via Bash (ask for a corrected path if missing).
3. **Capture target context:** read `references/setup-and-model.md` §Target selection and context and capture manifest, docs, or full single-file content.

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

3. **Locate the prior review (deterministic)** for drift tracking:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" prior --target "<target>" --root .
   ```

   Returns one JSON object (`found`, `prior: { artifact, store, target, date, status, findingCount } | null`, `checked`, `skippedInProgress`). Non-zero exit means corrupt frontmatter or unreadable review files (broken, never "no prior"). Hold `prior.store` for Step 8 `store diff --prior`; `found: false` means baseline review.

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

   **Database layer performance enrichment (opt-in):** when `.odin/config.json` sets `architecture.postgres_stats_env`, read `references/setup-and-model.md` §DB runtime evidence and follow its non-empty env check, `psql` query, and status recording rules (otherwise record `DB runtime: not configured`).

3. **Layer-split checkpoint.** Use `ask_user_question`: "Proposed split: {N} top-level layers, {file count} files. L0 — {names/count}; L1 — ...; {sub-layers}. Approve?". Header: "Layers". Options: "Approve (Recommended)"; "Adjust split"; "Reduce scope"; "Specify manually". Loop until approved.

4. **Turn the approved layers into an executable check (`layer-rules.mjs`):** read `references/setup-and-model.md` §Layer rules validation now to write `<scratchpad>/layers.json`, generate the config, and validate it.

### Step 4: Create Skeleton Artifact

1. **Read the template** at `${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/templates/architecture-review.md` FULLY.

2. Read `references/setup-and-model.md` §Skeleton and path discipline now and apply all of it: the metadata, the frontmatter, System Model and Drift Delta skeleton fields, and the path rule for every cite.

3. **Write the skeleton** (`status: in-progress`) and run `echo '{"target":"<target>","layers":[{"n":"0","name":"<name>"},...]}' | node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" init --artifact <path.md> --root .` per `references/setup-and-model.md` §Skeleton and path discipline.

4. **Edit-only updates & path discipline:** follow `references/setup-and-model.md` §Skeleton and path discipline for Edit-only updates (never hand-Edit inside store sentinels) and repo-relative `file:line` paths everywhere.

### Step 4.5: Emit the LikeC4 Architecture Model (current state)

**Gate:** SKIP when Step 2.7 was gate-skipped (no System Model) — note "LikeC4 model: skipped (no system model)" and proceed. Otherwise read `references/likec4-model.md` NOW and follow it exactly: start with `references/likec4-model.md` §Current-state emission, which lists every step.

Emission is **additive and non-blocking**: on any CLI unavailability it degrades to a one-line note in the artifact — never a checkpoint, never a pause. The model gets its end-state overlay at Step 11.

### Step 5: Slop-Lens Wave (two-wave, context-isolated)

Detect judgment-level slop linters miss in two waves. **Wave 1** runs metric-gated structural lenses (G, Lc, D) plus a lightweight sweeper. Step 5c's **warrant-driven** steering checkpoint then decides from the full deterministic seed surface whether **Wave 2** (cross-cutting lenses C, A, T, L, Sec, M, S, Fe, Fp, P) skips, runs selectively, or asks the developer for full/narrow/pause.

#### 5a. Build the Slop Map (shared across both waves)

Read `references/slop-map.md` NOW and assemble the map exactly per its template — one row per Step-2 signal (metrics blocks, tool ground-truth incl. the mutation scope-line semantics, arch-lint AS-/OG- rows, CodeScene CS- rows), filled from the Step 2 outputs.

The **co-change pairs are the temporal-coupling (Tc) lens in full** — there is no Tc agent; the deterministic metric IS the lens. They ride in the Slop Map and are consumed by the full Interaction Sweep (Step 6.5).

**Context isolation & citation contract (load-bearing):** apply `references/slop-map.md` §Context isolation and citation contract verbatim in every lens dispatch.

#### 5b. Wave 1 — Structural lenses (G, Lc, D)

Run the Step 5c `warrant.mjs` command (omitting `--owner-none` if Step 2.7 was skipped, or reuse its output if already run) and use its `wave1Run` / `wave1Skip` arrays to dispatch only live Wave-1 lenses (G, Lc, D) in a single multi-Agent message (never hand-count metric blocks). Before dispatching, read `references/core-prompts.md` §Wave-1 lens prompts and send each prompt verbatim with its placeholders filled, together with the D pair check and the `integration-scanner` it holds.

Wait for all Wave 1 agents. Collect their findings — these are structural findings (G, Lc, D) with provisional IDs, each keyed to a file and layer.

#### 5b2. Wave 1 Sweeper (lightweight, G+Lc+D only)

**Gate:** skip when fewer than 4 Wave 1 findings OR they span < 2 files. Otherwise dispatch ONE `interaction-sweeper`:

Read `references/core-prompts.md` §Wave-1 sweeper prompt now and send it verbatim with its placeholders filled; it also says where the sweeper's output goes.

#### 5c. Steering Checkpoint (warrant-driven)

Compute the warrant deterministically (`warrant.mjs` reads `file_count` and `target` from `metrics_out.txt`, counts dead exports+types under `target` from `--knip`, reads `--dup-families` when `jscpd` ran, and emits `wave1Run`/`wave1Skip` alongside Wave-2 `band` and `selectiveWave2`; omit `--knip` or `--dup-families` when absent):

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/warrant.mjs" \
  --knip=knip_out.json --dup-families=dup_families_out.txt --owner-none={owner_none} \
  --semantic=semantic_out.txt {--pre10 if pre-1.0} \
  < metrics_out.txt
```

In short: `skip` skips Wave 2, the verify gate and the full sweeper and goes straight to Step 7, `selective` runs Step 5d on exactly `selectiveWave2`, and `full` is the only band that asks the developer. Read `references/steering-checkpoint.md` §Steering bands and §Warrant inputs now, also when `warrant.mjs` is unavailable, and act on the band exactly per them.

#### 5d. Wave 2 — Cross-cutting lenses (C, A, T, L, Sec, M, S, Fe, Fp, P)

Read `references/wave2-lenses.md` NOW (only on a dispatching band — never when Wave 2 is skipped) and use its ten lens prompts verbatim for the selected subset, plus its `precedent-locator` dispatch in the same message.

Then apply `references/wave2-lenses.md` §Dispatch and collection: it says which lenses to send, what each receives, and how to collect their findings.

### Step 6: Verify Gate (anti-slop meta-guard)

The slop-wave findings are agent-generated and prone to confident-but-unread assertions — verify them before the developer ever sees them, so the review does not ship its own slop. Dispatch ONE `claim-verifier`:

Read `references/core-prompts.md` §Claim-verifier prompt now and send it verbatim with the candidate findings and ownership claims filled.

Read `references/triage-and-store.md` once in full now (hold all sections through Step 7; re-read only if lost after compaction) and apply §Applying Step-6 verdicts.

When the **Cross-model trigger** fires, read `references/optional-modes.md` §Cross-model verify now to offer the pass and handle its outcome.

### Step 6.5: Full Interaction Sweep (re-join ALL waves)

**Gate:** SKIP only when fewer than 4 verified findings survived Step 6 OR they span fewer than 2 files — interactions need surface area. Otherwise dispatch ONE `interaction-sweeper`:

Read `references/core-prompts.md` §Interaction-sweeper prompt now and send it verbatim with the verified finding set and co-change pairs filled.

Then read `references/synthesis-and-plan.md` §Interaction compound provenance and collect, hold and record the returned `IX` compounds per it.

When the **Cross-model trigger** fires (unless Step 6.5 gate-skipped), read `references/optional-modes.md` §Cross-model sweep now to offer the pass and handle its outcome.

### Step 7: Per-Layer Review and Triage (Loop)

**For each layer (and sub-layer) in top-down order (L0, L0.1, L1, ...)**, run the sub-steps below. The `## Layer N` section fills progressively; the tally is the visible progress marker.

If Step 6 did not load `references/triage-and-store.md` (for example after a `skip` band), read it once before Layer 0 and apply its sections below across every layer and batch without re-reading per layer.

#### 7.1 Read Files
Apply `references/triage-and-store.md` §Reading a layer at every layer: it covers batching, full reads and call-graph help.

#### 7.2 Dimension Sweep (10 dimensions)
Walk all ten across every file in the layer; hold candidates in memory (do NOT triage yet). These catch layer-local issues the slop lenses, which are file-targeted, do not. Read `references/dimension-sweep.md` at the FIRST layer (it applies to every layer) — it defines the ten dimensions and the exact candidate-list format (`L<layer>-<seq>`, lens `10dim`, Evidence, Quantified anchor, What/Why, provisional Severity / Effort / Blast radius / Class).

#### 7.3 Merge Verified Slop Findings (+ single-layer interactions)
Apply `references/triage-and-store.md` §Merge into the layer to this layer's candidates.

#### 7.4 Triage Each Candidate
Present each via `ask_user_question`: "L{X}-{YY} ({lens}) — {headline}. Evidence: `file:line` (`{quote}`). Anchor: {metric}. Why slop: {one sentence}. Pick an outcome.". Header: "L{X}-{YY}". Options: concrete action A; concrete action B; "Defer".
- Before the first triage call, apply `references/triage-and-store.md` §Triage options and every rule in it.
- When the **Cross-model trigger** fires, read `references/optional-modes.md` §Disputed findings in triage before triaging any `disputed` finding.

#### 7.5 Persist Each Triaged Finding
Persist through the findings store the instant an outcome is chosen — never hand-Edit inside the sentinel regions.

   Before the first `store add`, apply `references/triage-and-store.md` §Finding JSON and build each finding as one object per its field list, field shapes, seam rule and complete example.

   Before the first `store add`, also apply `references/triage-and-store.md` §Insert checks and rejections to every add. Then persist (heredoc keeps quotes/backticks intact):

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" add --artifact <artifact path> --root . <<'EOF'
   <the finding JSON — one object, verbatim>
   EOF
   ```

   After each `store add`, apply `references/triage-and-store.md` §Verify verdicts to the finding's Step-6 verdict.

   When the **Cross-model trigger** fires, read `references/optional-modes.md` §Cross-verify provenance before the first `store add`.

   To fix a persisted finding's text or evidence, apply `references/triage-and-store.md` §Content-field patches.

#### 7.6 Tally
Apply `references/triage-and-store.md` §Tally at every layer and every batch, then run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" render --artifact <artifact path> --layer <N> --tally
   ```

### Step 8: Drift Delta (content-hash fingerprints)

If Step 2 found no prior review: omit the Drift Delta section; the scorecard Composite already says "Baseline review". If a prior review exists but `prior.store` is `null` (legacy Markdown-only review): preserve the prior artifact reference, note "Drift comparison unavailable (prior review has no JSON store)", and skip `store diff`.

Otherwise read `references/drift-and-follow-ups.md` §Drift delta now to run `store diff` (using `prior.store` from Step 2.3), write the drift counts and model-drift line, and dispatch `claim-verifier` over `store.drift.resolved`. Then read `references/drift-and-follow-ups.md` §Resolved re-verify verdicts and act on every returned row per it.

When the **Cross-model trigger** fires, read `references/optional-modes.md` §Cross-model drift re-verify before reporting any Resolved row as fixed.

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

7b. **LikeC4 conformance gate (deterministic, before the flip, gated).** SKIP when Step 2.7 was gate-skipped (no System Model). Otherwise read `references/synthesis-and-plan.md` §LikeC4 conformance gate now and run its end-state update and standalone conformance gate before finalizing.

8. **Confirm + flip status** via `ask_user_question` ("{N} phases ({F} findings, {Files} files). Approve?"; Approve / Adjust boundaries / Resequence / Other). On approve: rebuild the `phases:` frontmatter array from the `### Phase N — name` headings via Edit (one `{ n, title, depends_on, blast_radius, effort }` per heading, body order), then finalize through the store — never hand-Edit the flip:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" finalize --artifact <artifact path> --health-score <healthy|drifting|degraded> --root .
   ```

   Then read `references/synthesis-and-plan.md` §Finalize gates for what `store finalize` checks and writes, and resolve any failed gate it names before re-running.

### Step 12: Present and Chain

Read `references/synthesis-and-plan.md` §Presentation template now and present the review summary, top 3 fixes, and design/implement/graduate chain verbatim.

### Step 13: Handle Follow-ups

1. Read `references/drift-and-follow-ups.md` §Follow-ups first; it holds the append-only rule, the narrow re-dispatch and when to re-invoke instead.
2. **Bump frontmatter** `last_updated` / `last_updated_by`; set `last_updated_note`. A follow-up edits the body of a stamped artifact, so re-stamp after the append: `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <artifact path> --stamp` — an unstamped follow-up reads as post-finalization tampering to the content-hash pin.

## Guidelines And Notes

Read `references/setup-and-model.md` §Review guidelines and notes for the standing review rules, subagent parallelism, and frontmatter keys. References are load-bearing: read each `references/*.md` at its pointer step, apply it verbatim, and never read a gated reference when its gate did not fire (`likec4-model`, `wave2-lenses`, `optional-modes`, `drift-and-follow-ups` §Drift delta) or the superseded `drift-fingerprints`. Never edit source files during the review.
