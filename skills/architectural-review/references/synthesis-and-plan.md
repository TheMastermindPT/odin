<!-- Read by architectural-review SKILL.md: Step 6.5 after the sweeper returns, Step 9 when a principle is captured, Step 9.5 after the cluster query, Step 10 before writing themes, and Step 11 after the plan query, after the topo-sort, and at each pre-finalize gate. Each section holds text moved verbatim from SKILL.md. Do not reword. -->

# Synthesis and the polish plan

## Cluster discovery (Step 9.5)

`store query --clusters` groups accepted/deferred findings by shared (a) **file**, (b) **exported symbol**, (f) **System-Model Entity/stage**, AND by (c) each **Depends-on** edge — each a >= 2-member cluster counted in `discovered` — flagging every cluster `known` (all members already share one cross-cut tag) vs `AUTO` (un-anticipated — the "subtract known themes" step, un-labelled by any human). Only the two NON-store-intrinsic dimensions stay orchestrator-combined against the query output: (d) `IX`-compound membership (Step 6.5 records) and (e) co-change pairs (`---co-change-candidates---`). Promote each `AUTO` cluster into a Step-10 candidate theme tagged `auto`, carrying its shared key as the provisional root-cause hypothesis; record the discovered-cluster count in frontmatter `clusters_discovered`. Read-only — no persistence, no render mutation.

## Root-caused themes (Step 10)

Themes are where findings become a story — but only if each names the DECISION that produced it, not merely what its findings have in common. Group findings into themes from four sources: (a) the hand-set cross-cut tags, (b) the Step 6.5 `IX` compounds, (c) the Step 9.5 discovered `auto` clusters, (d) the **System Model** — every `owner: NONE` entity becomes a first-class **ownerless-entity** theme (root cause: the entity's writes/invariants have no owning module), and findings sharing an entity cluster under it. Merge overlapping sources into one theme.

Write one `### T{N} — {theme}` block per theme. Each MUST carry:
- **Root cause** (required): the single architectural decision behind the cluster — a misplaced boundary, a missing/un-named vocabulary, a premature or absent abstraction, an ownerless invariant. "These are all in the validator" is a location, not a cause; "validation rules have no owning module so each caller re-derives them" is a cause. Pull the `IX` compound's Root cause verbatim when one seeded the theme.
- **Findings**: the constituent IDs (including any `IX-n`).
- **Thread**: one paragraph — how the findings compound, what fixing the root cause delivers, and the closing finding if any.

Also write the **Slop Inventory by lens** tables (D/C/G/A/T/L/M/S/Tc) from the accepted findings — omit any lens with zero. Confirm grouping AND the named root causes via `ask_user_question` (Approve / Merge / Split / Re-cause / Other).

## Polish plan (Step 11, items 2-6)

2. **Group by leverage:** Foundation (no deps, low risk) / Vocabulary (renames) / Locality (moves) / Structural (file splits, dir restructures) / Behavioural (shape conversions, dispatchers) / Public-API (additive surface, downstream coordination).
3. **Describe each phase** by agent-relevant signals: Findings (count + IDs), Files touched (count + paths), Blast-radius mix, Coordination, Class mix. Risk-flag phases touching on-disk format, public-API shape, or cross-module coordination.
4. **Write the Risk Rollup — fix these first:** start from the `---plan-rank---` block (Step 11.1 — the deterministic base ranking), then apply the **compound-risk promotion rule** (load-bearing): when >= 2 findings share an entity/boundary/root cause and combine into an emergent failure (a Step 6.5 `IX` compound, a Step 9.5 discovered cluster, a System Model `owner: NONE` entity, or a theme's root cause), rank the AGGREGATE — not its constituents. The interaction IS the defect: a cluster of three `Med` findings rooted in one bad boundary can top the list above any single `High`. Rank the *theme/IX root cause* as one line, list its constituent IDs beneath, and do NOT also rank the constituents individually. Name the top 3 (promoted aggregates eligible) with one-line ROI rationale. This is the prioritization the old artifacts never gave. Read `maturity` from `.odin/config.json`: with `prototype`, lead the Risk Rollup with the findings that block shipping and list hardening items as later work; with `production`, lead with data-safety and rollback items.
5. **Draw the ASCII phase dependency graph** + phase scope summary table + final tally. When Step 3.4 generated a layer-rules config, add an **"Adopt boundary rules"** deliverable to the earliest fitting phase (usually Foundation): inline the generated `.dependency-cruiser.cjs` in the phase body so the approved layer model becomes a permanent CI check — the review's direction findings stop regressing the day the config lands. Adoption mode depends on what exists: repo has NO dependency-cruiser config → place the file at the repo root; repo HAS one → the deliverable is a **merge** (append the generated `forbidden` rules — names are namespaced `no-upward-l*`/`boundary-*` — and drop the generated `no-circular` if one already exists), NEVER a replacement. Weight the Risk Rollup with `---volatile-hubs---` and `---bus-factor---`: a finding on a high `churn x inbound` file outranks the same finding elsewhere, and `top_share≈1.00` on a hot file means single-owner knowledge — call that out so fixes there get the owning developer in the loop.
6. **LikeC4 end-state emission (gated).** When Step 4.5 emitted a model, read the "Step 11 — fate tags and end-state views" section of `references/likec4-model.md` and apply it **append-only**: phase tags into `spec.c4`, fates via `extend` (+ `#planned` elements for the G/M-lens units the plan creates) into `model.c4`, the `end-state` and per-phase views into `views.c4`, then re-run the validate loop. This is the visual encoding of the aimed-at architecture; the Step 4.5 blocks are never rewritten. Skip silently when no model was emitted. **Declared-model deliverable** (per the same reference's "Adoption deliverables" section): when Step 2.2 folded `C4-` conformance rows, add an "Update the declared architecture model" deliverable to the fitting phase (append the accepted missing relationships, retire the dead ones, annotate elements with `metadata { dir }` so the next review's mapping is free); when the repo declares NO model, offer "Adopt an architecture model" with the emitted project as the starting point — merge-never-replace, same discipline as the dependency-cruiser deliverable.

## Interaction compound provenance (Step 6.5)

The lenses ran in two waves: Wave 1 lenses were isolated from each other (the Wave 1 sweeper alone saw G+Lc+D interactions), and Wave 2 lenses received Wave 1 context but were still isolated from full cross-wave interactions. This step undoes ALL isolation over the *verified* set from both waves and names the root architectural decision behind each cluster. It consumes the Wave 1 sweeper's `IX` compounds (re-grounding them alongside Wave 2 findings) and surfaces emergent defects no single wave's isolation could see. Without it, synthesis later (Step 10) is just grouping-by-tag.

Collect the returned `IX-<n>` compounds. Each carries: Kind, Constituent finding IDs, **Root cause**, >=2 cross-file evidence cites, why-it-compounds, aggregate severity. Verification provenance (deliberate, not a gap): the constituents passed the Step-6 gate, and the compound's own cross-file cites are grounded by the sweeper's re-read under its citation contract — the Step-6 verifier does NOT re-run on compounds. The root-cause clause is judgment; Step 10's theme checkpoint (`Re-cause` option) is where the developer contests it. These are **cross-layer by nature** — hold them for Step 9.5 (cluster discovery cross-checks them) and Step 10 (they seed the root-caused themes), and surface any whose constituents fall in a single layer during that layer's 7.3 merge. Record the `IX` count in frontmatter `interactions`.

## Methodology principles (Step 9)

Format captured principles into the Methodology Principles section (M{N} — name / Origin / Rule / Apply-to keep / Apply-to drop). A principle that should also bind FUTURE reviews goes through the same record offer as a durable rejection (`references/standing-decisions.md`, Record).

## Plan query output (Step 11, item 1)

`store query --plan`'s `---plan-order---` block IS the topo order over the accepted findings (dependency-free first; a `CYCLE-BROKEN` flag marks any `dependsOn` cycle — resolve the cycle or note it in the phase body), and `---plan-rank---` is the base `severity × blast-radius / effort` ranking (weights documented in the block's header line).

## Citation-path gate (Step 11, item 7)

`check-citations.mjs` exits non-zero and lists every **ambiguous bare-basename** cite (`service.ts:329` in a repo with three `service.ts`) — the un-greppable form the path-discipline prose keeps leaking from dense System-Model stage cells. For each one, grep the repo for the basename, pick the file the surrounding prose means, rewrite the cite repo-relative from the repository root, and re-run until it exits 0. A flagged cite INSIDE a store-managed sentinel region is fixed via `store update` (`{id, what: "<corrected prose>"}` etc. — content fields re-validate like add), never a hand-Edit; store-inserted prose is already citation-linted at `add`, so gate hits there should only be pre-lint legacy records. Do NOT flip status while it fails — an ambiguous cite is as broken as a wrong line.

## LikeC4 conformance gate (Step 11, item 7b)

   - **(a) Update the declared model to the END STATE** (deliverable): the polish plan changes the target architecture, so add/rename the elements + relationships the plan introduces and drop what it removes, then re-export (`npx likec4 export json`) — this makes the model a living contract, not a snapshot.
   - **(b) Run the standalone conformance gate** over the updated model vs the Step-2 import graph:
     ```bash
     node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/likec4-conformance-gate.mjs" --model <export.json> --graph <depcruise.json> [--target <prefix>] --max-undocumented 0
     ```

     Exit 1 (undocumented edges exceed the threshold) BLOCKS the finalize: either document each undocumented edge as a declared relationship or record it as an accepted finding, then re-run. Exit 0 (pass) OR degraded (model/graph unavailable — additive/non-blocking) proceeds to `store finalize`. The gate stays a SEPARATE script (locked decision): the shared store never imports LikeC4 — conformance composes at the SKILL.md level exactly where check-citations sits.

## Finalize gates (Step 11, item 8)

   `store finalize` gates (every finding triaged; the verdict is a real enum value, never `pending`; no evidence citation went ambiguous since insert; the rebuilt `phases:` frontmatter n-set matches the body's `### Phase N —` headings and every entry carries `n` + `title` — a wrong hand-rebuild is refused, not shipped), writes `health_score:`, flips `status: ready` in both the artifact and review.json, and stamps `content_hash:` as the LAST frontmatter field — AR artifacts now carry the same staleness pin research/design stamp at their flips. Non-zero exit names the failed gate; resolve and re-run.

## Presentation template (Step 12)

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
