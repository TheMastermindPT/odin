---
name: deep-review
description: "Conduct comprehensive code reviews of pending changes, a branch, or a PR using parallel specialist agents that audit the diff, compare against peer code, and verify every claim before reporting it. Use whenever the user asks to 'review this', wants pending changes, a PR, a branch, or a diff reviewed, or asks for a code review — even a quick one. Produces review documents in .odin/artifacts/reviews/."
argument-hint: "[scope] [lane=<lane>] [signal=high|normal] [design=<design-path>] [boundary=on] [--pr <N>] [peers=on]"
shell-timeout: 10
contract:
  produces:
    kind: produces
    meta:
      artifactKind: review
    data:
      type: object
      required: [blockers_count]
      properties:
        status:
          enum: [in-progress, in-review, ready]
        review_status:
          enum: [complete]
        merge_status:
          enum: [blocked, clear]
        signal:
          enum: [high, normal]
        blockers_count:
          type: integer
          minimum: 0
  consumes:
    meta:
      world: working-tree
---

# Code Review

Review changes across **Quality**, **Security**, **Dependencies** lenses. Valid scopes: `commit` | `staged` | `working` | hash | `A..B` | PR branch. **Empty scope defaults to feature-branch-vs-default-branch first-parent review** (default branch auto-detected; see Step 1).

## Input

`$ARGUMENTS` — scope: `commit` | `staged` | `working` | a commit hash | `A..B` range | PR branch name. Empty defaults to feature-branch-vs-default-branch (first-parent). Deep-review and validate run over the whole feature's range, not per slice, after its last authorized slice (normal: after that slice's human acceptance). When `$ARGUMENTS` carries `lane=`, `signal=`, `design=`, `peers=on`, or `boundary=on`, read `references/scope-and-lanes.md` §Argument tokens.

When `$ARGUMENTS` carries `--pr <N>`, remove `--pr <N>` before scope resolution and read `references/pr-triage.md` to fetch and triage open PR threads and bot review comments.

## Metadata

```!
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/skill-context.mjs" now git
```

## Flow

1. Input → 2. Wave-1 dispatch → 3. Wave-2 dispatch → 4. Wave-3 dispatch → 5. Reconcile → 6. Verify → 7. Write artifact → 8. Present → 9. Follow-ups

**File-orientation contract**: agents reason about *files* as coherent units. Hunks are evidence *within* a file's analysis, never the unit of analysis. The `-U30` patch (Step 1) inlines function-level context so agents rarely need extra `Read` calls.

## Conventions

- **Citation contract** (every Wave-2+ agent, every step): every `file:line` citation MUST carry the literal line text in backticks — `file:line — \`<verbatim line>\` — <note>`. Omit any finding whose line you cannot quote verbatim.
- **Severity**: 🔴 fix before merge · 🟡 fix soon · 🔵 nice-to-have · 💭 discuss.
- **References** (progressive disclosure; read each file at the step its pointer names, under `${CLAUDE_PLUGIN_ROOT}/skills/deep-review/`): `references/scope-and-lanes.md` (Input, Step 1) · `references/pre-wave-gates.md` (Step 2) · `references/gated-prompts.md` (Waves 1-3) · `references/discovery-map.md` (Step 2) · `references/core-prompts.md` (Steps 2, 3, 4b, 6) · `references/high-signal-mode.md` (Steps 3, 7) · `references/quality-surfaces.md` + `references/security-sinks.md` (Step 3, inlined verbatim) · `references/wave-3.md` (Step 4) · `references/severity-model.md` (Steps 5, 6) · `references/optional-modes.md` (Steps 6, 9) · `references/artifact-and-presentation.md` (Steps 6-8) · `references/pr-triage.md` (`--pr <N>`).

## Steps

### Step 1: Resolve Scope and Assemble the Diff

1. **Resolve scope via the bundled helper.** Determine the scope spec from the value the user supplied (visible in `## Input` above as the substituted argument). If empty, use the literal string `auto`; if ambiguous (prose, mixed list, unrecognised branch name), clarify via `ask_user_question` with the options in `references/scope-and-lanes.md` §Clarifying the scope, then re-invoke. Then run:

   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/deep-review/_helpers/review-range.mjs" "<scope-spec>"
   ```

   The helper emits labeled scope fields plus `changed_files_manifest`, reviewable/excluded counts, shard metadata, and `prior_review`, followed by the changed/in-scope/peer/companion blocks. Read these as authoritative; never re-derive them by hand. The JSON manifest is the complete, uncapped file contract and includes path categories and shards.

   For argument mapping read `references/scope-and-lanes.md` §Scope-spec translation table; when the helper prints `strategy: unrecognised`, `worktree:`, or `warnings:`, read `references/scope-and-lanes.md` §Helper output branches.

2. **Confirm strategy** from the helper output: read `references/scope-and-lanes.md` §Strategies.

3. **Bail-out before patch assembly.** Read `manifest.changedFiles`. If empty, print `No changes in scope {scope}. Exiting.` and STOP. Do not write an artifact.

4. **Assemble review patches from the manifest.** This preserves the union of commit changes, writes one worktree-safe patch per shard, uses `-U30`, and automatically retries patches larger than 1 MB with `-U10`:
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/deep-review/_helpers/assemble-review-patches.mjs" "<changed_files_manifest>"
   ```
   Read the returned patch list, then re-read the updated manifest. `ChangedFiles` is `manifest.changedFiles`; `ReviewPatches` is `manifest.patches`. Each patch owns exactly the files listed beside it. Never build or split patches by hand.

5. **Read derived scope flags** from the helper output (deterministic; do not re-derive by hand) per `references/scope-and-lanes.md` §Derived scope flags.

6. **Set the review depth from the lane.** Run `lane.mjs --range <range>` for the `first-parent` and `explicit-range` strategies, or `lane.mjs --working` for `working-tree` (as `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/lane.mjs" …`). The lane is the higher of the passed `lane=<lane>` token and `lane.mjs` (raise-only, as `mergeLane`), so a review never runs below the slice it reviews. For a broken or missing lane, see `references/scope-and-lanes.md` §Broken lane. Depth: `fast` → light, `normal` (or an older `rigorous`) → full (the **Lanes** table in `skills/_shared/candidate-workflow.md`). Record the depth, the lane and its reasons under `## Reconciliation Notes`.
   - **Light**: see `references/scope-and-lanes.md` §Light depth.
   - **Full** — every step as written below.

   The deterministic pre-wave gates run in every lane, and claim verification runs in every lane (Step 6).

7. **Set the signal mode.** Run `node "${CLAUDE_PLUGIN_ROOT}/skills/deep-review/_helpers/review-signal.mjs" --manifest "<changed_files_manifest>" --depth <light|full>`, adding `--signal <value>` when a `signal=` token was passed. Then read `references/scope-and-lanes.md` §Signal mode rules.

### Step 2: Dispatch Wave-1 — Integration + Precedents + Deps/CVE + Peer-Mirror

**Pre-Wave-1 deterministic gates run before agent dispatch.** At light depth (fast lane) this step dispatches only the input-gated Wave-1 lenses (Step 1.6). Create the capability snapshot once:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/deep-review/_helpers/review-preflight.mjs" "."
```

Read `references/pre-wave-gates.md` NOW and execute only gates supported by this snapshot and repository configuration. Digest successful results into the Discovery Map. Record each unavailable capability once; its matching lens retains full coverage. Structured diagnostics from non-zero commands are findings, while empty/malformed output is an unavailable gate.

**Build the gated prompts first.** Before writing the dispatch message, check the Wave-1 gates (`PeerPairs` non-empty with `peers=on`, `ManifestChanged`, opengrep unavailable). If any fired, Read `references/gated-prompts.md` NOW and build each fired agent's full prompt from its fenced block, substituting its `{placeholders}`. Never send an Agent call whose prompt still holds a `{placeholder}`, the word `PLACEHOLDER`, or a "Read §…" instruction in place of the prompt text.

Spawn ALL of the following in parallel at T=0 in a **single message with multiple Agent tool calls**. Do NOT wait for integration-scanner before dispatching precedents / dependencies / CVE — they do not consume Discovery-Map output, only `ChangedFiles` and the manifest diff (both orchestrator-produced in Step 1).

**Agent — Integration map** (full depth; not dispatched in the fast lane; never substitute an inline orchestrator trace for cost or convenience):
- subagent_type: `odin:integration-scanner`
- Prompt: "Read `{changed_files_manifest}` and map inbound references, outbound dependencies, and infrastructure wiring for every path in `changedFiles`. Flag auth-boundary crossings and config/DI/event registration touching these paths. Do not analyse code quality; connections only, in your standard output format."

**Agent — Precedents** (full depth; not dispatched in the fast lane): read `references/core-prompts.md` §Precedents lens and dispatch `odin:precedent-locator` here (not in Wave-2), passing `{changed_files_manifest}`, not a pasted file list.

**Gated Wave-1 agents**: when a gate fired, dispatch its agent in this same message per `references/gated-prompts.md` §Wave-1 gated agents.

**Spec conformance (always run at Step 2):** Read `references/gated-prompts.md` §Spec Conformance to resolve any linked external issue and emit the required `## Spec Conformance` status line (distinct for no issue, `gh` unavailable, and `gh` failed); dispatch its `diff-analyst` only when an issue resolves.

While these agents run, build the inline map parts in `references/discovery-map.md` §Inline map parts.

**Wait for `integration-scanner`, the peer-mirror agent, and every sink-candidate shard sweep (when dispatched)** before Wave-2. Digest their results into the Discovery Map. Precedents / Dependencies / CVE continue in the background; **Precedents MUST be awaited before Step 5 begins** (except in the fast lane, where it is not dispatched). Dependencies / CVE also merge at Step 5 but may arrive later.

Read `references/discovery-map.md` NOW for the map template, clustering/role-tag/symbol rules, tool-digest rules, and Project standards extraction; build the map before Wave-2.

### Step 3: Dispatch Wave-2 — Quality + Security Lenses

Dispatch all shard lenses in one parallel wave, in batches. `WAVE2_MAX_AGENTS = 20`, the host's concurrent-subagent cap: send at most `WAVE2_MAX_AGENTS` Agent calls per message; queue the rest and start each one as a slot frees. Spawn one Quality `diff-analyst` per ReviewPatch. Spawn one Security `diff-analyst` per ReviewPatch whose shard category is `mixed`, `source`, `migration`, `config`, `manifest`, or `other`; docs-only and test-only shards skip Security (in the fast lane no Security lens runs). Each agent receives the Discovery Map and its own patch path. Precedents / Dependencies / CVE are already running from Wave-1.

In high-signal mode, read `references/high-signal-mode.md` §Wave-2 changes before dispatching Wave-2.

**Wave-2 context isolation (LOAD-BEARING — violations cause silent quality collapse)**: Each Wave-2 agent receives EXACTLY two things, nothing else: (1) the Discovery Map and (2) its resolved shard patch path.

When the Discovery Map plus the lens block is over 8 KB, see `references/core-prompts.md` §Shared context in files.

**DO NOT paste into Wave-2 prompts**, under any circumstance, even if the orchestrator has already received them:
- raw integration-scanner output (the Discovery Map already summarises its auth/ref/wiring findings)
- precedent-locator output
- Dependencies lens output
- CVE lens output
- any prior Wave-2 or Wave-3 output from earlier runs in the same session

Why: `references/core-prompts.md` §Why Wave-2 isolation is load-bearing.

**Self-check before dispatching Wave-2**: read your outgoing Agent prompt. If it contains any content from Wave-1 agent RESULTS beyond the Discovery Map you synthesised, strip it. The Discovery Map is the contract; raw outputs are reconciliation-only.

**Quality and Security lenses** (`diff-analyst`): read `references/core-prompts.md` §Quality and Security lenses before dispatch; it substitutes `{{QUALITY_SURFACES}}` and `{{SECURITY_SINKS}}`.

**Wait for every shard lens to complete**, then merge outputs in ReviewPatch order and preserve row order within each patch. Precedents / Dependencies / CVE from Wave-1 may still be running; gather them before Step 5, not before Step 4.

**Assign finding IDs now** (orchestrator-side, before Wave-3): number Quality's rows `Q1..Qn` and Security's rows `S1..Sn` in output order. Ordinals never renumber.

### Step 4: Dispatch Wave-3 — Predicate-Trace + Interaction Sweep + Gap-Finder

At light depth (fast lane) skip all of Step 4 and record `Wave-3: skipped (fast lane)`.

Once Wave-2 (Quality + Security) completes, dispatch 4a and 4b as parallel agents **in a single message**; compute 4c inline (orchestrator-side set arithmetic — no agent). They do NOT consume each other's output:

Read `references/wave-3.md` now.

#### Step 4a: Predicate-Trace

See `references/wave-3.md` §Predicate-Trace (Step 4a).

#### Step 4b: Interaction Sweep

**Gate**: SKIP this sub-step (do not dispatch 4b) when EITHER `len(ChangedFiles) < 2` OR the Quality lens returned fewer than 4 total observations across all files. Emergent interactions need surface area; tiny diffs cannot structurally produce them.

Otherwise spawn ONE `interaction-sweeper` in parallel with 4a (at full depth, never substitute an inline orchestrator sweep for cost or convenience):
  Read `references/core-prompts.md` §Interaction Sweep first: its prompt goes byte-for-byte, and it says how to handle the reply.

#### Step 4c: Gap-Finder (orchestrator-side coverage arithmetic)

See `references/wave-3.md` §Gap-Finder (Step 4c); compute it inline while 4a / 4b run.

**Wait for ALL of 4a / 4b AND the Precedents agent from Wave-1 to complete** before proceeding to Step 5 (Reconciliation). Precedents is a **hard gate** (except in the fast lane, where it is not dispatched) — severity weighting in Step 5 reads its follow-up-within-30-days counts. Dependencies / CVE: see `references/gated-prompts.md` §Wave-1 gated agents. 4c has no wait — it completes synchronously with the orchestrator.

### Step 5: Reconcile Findings

**Barrier**: Step 5 MUST NOT begin until the Precedents agent has returned — except in the fast lane, where Precedents is not dispatched, Step 5 does no precedent weighting, and the review records `precedents: skipped (fast lane)`. Severity weighting depends on historical follow-up counts; starting reconciliation without them produces mis-weighted severities that the verification pass (Step 6) cannot correct.

**Resolution integrity check** (load-bearing): when Precedents returns a commit that claims to resolve or supersede a current finding, run `git merge-base --is-ancestor <precedent-hash> <TIP>` before accepting the resolution.
  Outcomes: read `references/severity-model.md` §Resolution integrity outcomes.

1. **Compile and classify evidence** per lens: read `references/severity-model.md` NOW (also governs Step 6 tag application) and apply its per-lens classification, Precedents weighting, and CodeScene rules.

2. **Weigh approved design decisions before severity:** read `references/severity-model.md` §Approved design decisions.

3. **Adjudicate inline:**
   Run `references/severity-model.md` §Adjudication.

4. **Emit the reconciled severity map** — authoritative severity per finding. Keep the per-pass grouping (do NOT tag each finding with its originating lens in prose; the H2 it sits under is the tag).
   Apply `references/severity-model.md` §Severity map rules (cascade detection included).

### Step 6: Verify Findings

Before writing the artifact, spawn ONE `claim-verifier` whose sole job is to ground every reconciled finding in the actual code at its cited `file:line`.

When `review.cross` is enabled in `.odin/config.json`, the developer asks for a second model, or a cross-model run was attempted (any outcome, including `unavailable`, `broken`, or `changes-required`), read `references/optional-modes.md` §Cross-model findings before dispatching `claim-verifier`. With `review.cross` on, this range run is the feature's one cross-model review: slice reviews skip it unless the developer asks.

**Dispatch** after Step 5's reconciled severity map is final, before Step 7 writes anything. First apply the **InScopeFiles pre-filter**: drop any finding whose cited `file` ∉ `InScopeFiles` (orchestrator-side set arithmetic, matches Step 4c's idiom). On `first-parent` strategies `InScopeFiles ⊊ ChangedFiles` is expected — this is where back-merge sidecar findings get dropped. Record the dropped count in `## Reconciliation Notes` so the omission is auditable. Then dispatch the filtered map:

  Read `references/core-prompts.md` §Claim verifier now; paste the filtered map into its prompt.

**Apply the verifier's tags** per `references/severity-model.md` §Applying the verifier's tags.

Carry every verifier result into Step 7. See `references/artifact-and-presentation.md` §Carrying verifier results.

**Do not skip this step** — claim verification runs in every lane; it is the only mechanism that stops confident-but-unread lens assertions from reaching the artifact.

### Step 7: Write the Review Document

Read `references/artifact-and-presentation.md` §Finding IDs, annotations and section rules before filling the store.

1. **Determine metadata** from the Metadata block at the top of this skill per `references/artifact-and-presentation.md` §Metadata.

2. **Create the write-once review store.** Create the target `.md` as an empty placeholder, then initialize it with review metadata (date/author/repository/branch/commit/review_type/scope/scope_strategy/in_scope_files_count/signal/status/review_status; `signal` is the Step 1.7 mode) and pre-rendered trailing sections (Reconciliation Notes/Pattern/Impact/Precedents/Recommendation):
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" init --review --artifact <review.md> --root . < <review-init.json>
   ```

3. **Persist all verification outcomes atomically.** Pipe one JSON array (`kind:"dr"`) to `add-many` covering all five verification tags (non-Verified records carry `verifyNote`; Falsified/Resolved use `status:"withdrawn"`):
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" add-many --artifact <review.md> --root . < <findings.json>
   ```
   Validation is all-or-nothing: if any record fails, fix the array and rerun; never fall back to one-by-one adds. In high-signal mode, see `references/high-signal-mode.md` §Hygiene records.

4. **Classify drift against the same-branch baseline.** When `PriorReview != (none)`, run before rendering:
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" diff --artifact <review.md> --prior <PriorReview> --root .
   ```
   This persists `NEW`, `Still-open`, `Regressed`, and resolved counts. When there is no baseline, omit the Drift Delta section.

5. **Render once from the store:**
   ```bash
   node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" render --review --artifact <review.md> --root .
   ```
   `renderReview` derives severity, verification, blockers, and merge status from the persisted records.

6. **Run the citation-path gate:** `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/check-citations.mjs" <review.md> --root .`. Fix ambiguous basenames per `references/artifact-and-presentation.md` §Citation gate fixes. Rerender and repeat until the gate exits 0. Never hand-edit the rendered body.

### Step 8: Present Summary

Before presenting, count the fix rounds per `references/artifact-and-presentation.md` §Fix-round count.

```
Review written to:
`.odin/artifacts/reviews/{filename}.md`

Severity:     {C} critical · {I} important · {S} suggestions
Lenses:       {Q} quality · {Se} security · {D} dependencies
Verification: {V} verified · {W} weakened · {F} falsified (dropped) · {VR} resolved · {VU} unverifiable
Advisor:      {adjudicated | inline}
Spec:         {Spec Conformance status line}
Review:       complete · Merge: {blocked | clear} · {B} blockers (from frontmatter blockers_count)
Depth:        {light | full} ({lane} lane)
Signal:       {high | normal} ({Step 1.7 reason})

Top items:
1. {ID} — `file:line` — {headline}
2. {ID} — `file:line` — {headline}
3. {ID} — `file:line` — {headline}

Ask follow-ups, or chain forward.

---

💬 Follow-up: describe the question in chat to append a timestamped Follow-up section. Retired IDs stay retired; re-run `/odin:deep-review` for a fresh review.

**Fix step:** when `Merge: blocked`, run `/clear`, then `/odin:implement <review-path>` — implement turns the verified 🔴 and 🟡 findings into fix commits on the branch, then deep-review runs again on the branch. After 1 fix round with the review still `Merge: blocked`, stop and ask the developer with `ask_user_question` (open findings and choices); never start a second fix round unasked. When the developer allows one, ask in the same question whether deep-review runs again after it; a third deep-review, even a targeted one, never starts unasked, nor one after fixes picked from a clear review. Without that rerun, record that round's fixes as an unreviewed delta in the design's Developer Context, with the developer's words, and go to validate.

**Next step:** `/odin:validate <design-path> <reviewed-range>` — once the review is `Merge: clear`, validate certifies the final code against the approved contract (`<design-path>` from the `design=` token; without a `design=` token, validate asks for the contract). Run `/clear` first, then this command, so the next stage starts in a fresh session; stop here instead if a developer decision or any other **Lanes** stop is pending.

**Graduate (when triggered):** if any verified finding carries `mechanizable` or has `driftClass` `Still-open` or `Regressed`, suggest `/odin:graduate <fp or finding ID>` as an optional follow-up.
```

**Write the handoff (a step, not part of the message):** before printing the closing message, unless a stop is pending, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/handoff.mjs" write --next "<the next-step command>" [--artifact <path>] [--slice <id>] [--lane <lane>] [--decision "<open decision>"]...`; after `/clear`, Claude Code shows it once.

### Step 9: Handle Follow-ups

- Read `references/optional-modes.md` §Follow-ups first.
- **Retire a PERSISTED finding a follow-up re-verification falsifies (retire-not-delete).** When a follow-up re-verification invalidates a finding already written to `review.json` (distinct from the Step-6 gate above, whose candidates were never persisted), apply it via the store — never a hand-Edit:
  ```bash
  echo '{"id":"<ID>","verify":"Falsified","verifyNote":"<why it no longer holds>"}' | node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" update --artifact <review.md> --root .
  ```
  `status` flips to `withdrawn` (the record is RETAINED, append-only; `renderReview` omits it from the body but the `verification` count still reflects it), then re-run `store render --review`. This is the "DR falsification" trigger the AR verify-verdict wiring refers to.

## Important Notes

- **Read-only review**: deep-review stays read-only — it never edits code; findings become fix commits on the branch through `/odin:implement <review-path>`, one fix round at most before the developer decides (Step 8). Fix rounds are counted from the fix commits since the last slice commit: the commits carrying a `Review:` trailer, as `git log --format='%(trailers:key=Review,valueonly)' <range>` prints them (Step 8).
- **Frontmatter**: `allowed-tools` is intentionally omitted — the skill inherits `Agent`, `ask_user_question`, `Write`, `web_search`, `todo`. Do NOT re-add the line.
- **Load-bearing invariants**:
  - Preserve severity emoji and frontmatter keys verbatim (`artifacts-locator`/`artifacts-analyzer` grep these); scope stays orchestrator-owned and agent contracts (`claim-verifier.md:11-30`) stay scope-blind.
  - Read each `references/*.md` at its step pointer; never send `{{QUALITY_SURFACES}}` or `{{SECURITY_SINKS}}` raw (substitute verbatim with leading HTML comment stripped).
