<!-- Read by deep-review SKILL.md at Step 5 start; §Verification tag semantics & application also governs Step 6. Content moved verbatim from SKILL.md — apply as written, do not reword. -->

# Severity & verification model

## Evidence classification per lens (Step 5.1)

   - **Quality** — 🔴 traced flow contradiction (dropped error path, missing validation on a sink, null-deref); 🟡 blast-radius × complexity-delta (hot path + new allocation, ABI change without migration); 🔵 pattern divergence with nearby template; 💭 composite-lesson architecture concern.
     - *CodeScene regression* (Discovery Map `Code Health` regressions) — 🟡 by default for a failed quality gate, `degraded` verdict, or score drop on an in-scope file; 🔴 when the map's `declared threshold` exists and the file's new score breaches it (cite the threshold's `file:line` in the evidence). A file already below the threshold at base whose score did not drop stays 🟡 (pre-existing debt, not this diff's regression). An improved/stable file is never a finding.
     - *Test quality* (surface 4) — 🟡 a test that cannot fail, or mocks the unit under test, while it is the only coverage of risk-bearing behaviour (false coverage); 🔵 otherwise, and for private-internal assertions beside a real behavioural assertion.
     - *Documented standards* (surface 14) — 🟡 violation of a `hard` rule or a standing decision; 🔵 a `preference` rule. Never 🔴 on the rule alone — reach 🔴 only through a traced defect another surface proves. Every such finding's evidence names the rule id and its `source-file:line`.
     - *Simpler design* (surface 15) — 🔵 when the cited alternative already exists in the repo or its installed dependencies; 💭 for a simplification with no existing alternative. Never 🟡 or 🔴: precedent weighting, cascade detection and the interaction-sweep promotion never raise it, and it is never an interaction constituent. Mark its title line `[advisory]`.
   - **Security** — 🔴 concrete user-reachable source→sink trace via Discovery Map auth-boundary (reject hits without explicit trace; the trace must CITE the boundary/guard site's `file:line` so Step 6 can re-walk the guard claim — an uncited boundary promotion is unverifiable and stays 🟡); 🟡 concrete crypto issue (weak hash in auth/integrity role, non-constant-time compare, hardcoded key material); 🔵 divergence from a secure example in the same file; 💭 architectural question.
   - **Dependencies** — 🔴 Critical/High CVE in touched dep OR lockstep-contract violation; 🟡 Moderate CVE, outdated major with migration path, license incompatibility; 🔵 minor/transitive drift; 💭 architectural dep question.
   - **Interaction-sweep** — 🔴/🟡 only (no 💭): 🔴 concrete emergent failure across ≥2 files/components; 🟡 multi-component mismatch with bounded blast radius or existing mitigation. **Promotion rule**: when ≥2 lens findings share the same entity/flow and combine into an emergent failure, the aggregate is 🔴 even if each constituent was 🟡/🔵. The interaction IS the defect — don't leave constituents at their original severity and skip the cross-finding bullet.
   - **Hygiene** (high-signal mode only): convention, R2 duplication, test quality and doc-only items from the one hygiene pass: 🔵 at most (💭 for a discussion item), never 🟡 or 🔴, and at most `HYGIENE_CAP` (15) rows. Store them with `section: "hygiene"`; record how many the cap left out under `## Reconciliation Notes`. Precedent weighting, cascade detection and interaction promotion never raise them, and a Weakened one drops to 💭. In this mode a Quality row that is not a behavior defect (wrong result, lost data, security, a broken documented workflow, a bypassable gate) moves here at 🔵.
   - **Gap-finder** — 🟡 uncovered risk-bearing region in a changed file with no lens coverage; 🔵 low-impact gap (style-only or defensive-only region missed). No 🔴 (gap findings are uncertain by nature).
   - **Peer-mirror** — treat every Missing/Diverged row as a finding. Base severity 🔵. **Bump to 🟡** when the missing invariant is a domain-event emission, a precondition guard on a state-mutating method, or a persisted-field invariant. **Bump to 🔴** when the missing invariant intersects a dispatch site the diff touches (switch/map/table/registry enumerating the peer's type alongside the new type — detectable from integration-scanner's `Wiring/config` output and the Discovery Map's `[config]`/`[hub]` files). Rationale: a missing mirror on a dispatched invariant is a silent-stranded-state cascade constituent; on a non-dispatched invariant it is a style issue. Record every peer-mirror bump in `## Reconciliation Notes`.
   - **Precedents** → compile into `## Precedents` (table: `hash | subject | 30d-follow-ups | note`), composite lessons below. **Severity weighting** (skipped in the fast lane, where Precedents is not dispatched and `## Precedents` is omitted): for each current finding, count precedent commits touching the same symbol/file that had ≥1 follow-up fix within 30 days. If count ≥ 2, bump the finding one severity tier (🔵→🟡, 🟡→🔴); cap at 🔴. Record the bump by annotating the finding's title line `[precedent-weighted]` — do NOT emit a separate reconciliation section.
   - **CodeScene business case** (tool-gated, when the `codescene_code_health_refactoring_business_case` tool is available AND the Discovery Map has per-file CodeScene scores): for each 🔴 finding whose cited file has a Discovery Map score < 9.0, run `codescene_code_health_refactoring_business_case` on that file. The tool returns optimistic/pessimistic ROI estimates (% development speed improvement, % defect reduction). Annotate the finding's title line `[roi: +{X}% velocity, −{Y}% defects]` and cite the estimates in the artifact's `## Recommendation` table. This does NOT bump severity — ROI is corroboration, not a tier change — but it transforms "fix before merge" from a hand-wavy opinion into a data-driven argument. If the tool is unavailable, skip silently — no degradation.

## Design-accepted findings (Step 5.2)

   - A finding whose flagged behavior an approved design decision explicitly chooses (the decision names the same entity, flow or trade-off, not merely the same area) moves to 💭 and its title line gets `[accepted-by-<ID>]`. This applies to every lens, Interaction-sweep included — the one exception to its no-💭 rule. Precedent weighting, cascade detection and interaction promotion never raise it again.
   - It keeps its severity when the code diverges from what the decision chose (the decision says X, the code does Y): that divergence is the defect. Cite the decision's line in the evidence either way.
   - Record each move in `## Reconciliation Notes` as `<finding ID> → 💭 (accepted by <ID>: <one line>)`, so the reader can contest the decision rather than the finding.

## Cascade detection (Step 5.4)

   - **Cascade detection** (load-bearing): before emitting severities, scan findings for these triples and emit a 🔴 Cross-Finding bullet if any fires —
       • *{entity reaches state X} + {no event on that transition} + {consumer filter excludes X}* = **silent stranded state**
       • *{check-then-act on shared resource} + {no ordering primitive} + {retry/replay path}* = **duplicate-processing cascade**
       • *{spec A accepts Y} + {spec B rejects Y} + {workflow depends on both}* = **contradictory-predicate deadlock**
     When `PriorReview` exists, check that exact same-branch baseline plus Precedents: if either names a cascade whose constituents appear in current findings, cite it and assert reproduction. Missed cascades are the biggest historical quality regression; prefer false positives here.

## Verification tag semantics & application (Step 6)

**Before applying tags** — re-read every Weakened and Falsified justification (the tag is a summary; the justification is the evidence). Per `agents/claim-verifier.md` tag semantics: Weakened = narrower, Falsified = wrong direction, Resolved = real but already fixed, Unverifiable = reading cannot settle it, Verified = correct or understated. If a justification contradicts its tag (e.g. "inverted" / "opposite" under Weakened, or "worse than stated" under Weakened), override before applying the rules below. Also verify identity on the ID set — exactly one row per input finding; re-dispatch `claim-verifier` on any missing IDs before proceeding.

**Apply the tags** (on the corrected tag):
- **Falsified** findings — remove from the artifact entirely. Their ID is retired (never reused); the retirement is counted in the frontmatter `verification` string (`F` dropped) and nowhere else.
- **Weakened** findings — demote one severity tier (🔴→🟡, 🟡→🔵, 🔵→💭). Rewrite the finding's evidence line to reflect the narrower claim. An interaction finding (`I<n>`) that comes back Weakened at 🟡 is demoted to 🔵 suggestion: the one exception to its no-🔵 rule.
- **Resolved** findings — remove from the artifact body: the defect was real and is already fixed. Persist them with `status:"withdrawn"`; they are counted as `resolved`, never as false positives.
- **Unverifiable** findings — carry through at their tier. Persist the verifier's justification, including the settling run, as `verifyNote`; `renderReview` shows it under the finding as "Unverifiable — settle by".
- **Verified** findings — carry through unchanged to Step 7.
- **Edge case**: if a 🔴 Cross-Finding Interaction bullet relies on constituents that are now Falsified, Resolved or Weakened, re-evaluate the interaction. Drop the interaction if it no longer stands on ≥2 Verified constituents from different files.

## Resolution integrity outcomes (Step 5)

  - Ancestor: the precedent IS in the reviewed branch; mark the finding `resolved-by: <hash>` and demote its severity to 💭 (kept for context).
  - Not ancestor: the precedent is on a different branch / not merged; treat it as **context only**. Do NOT mark the finding resolved; annotate the precedent's row in `## Precedents` third column `NOT ancestor of {TIP} (context only)`.
  - Orchestrator unable to run git (e.g., `staged` / `working` scope with no commit): skip the check and annotate `resolution: unverified`.

## Approved design decisions (Step 5.2)

When a `design=<design-path>` token was passed, Read that artifact's `Decisions` section now and list each settled decision as `<ID> — <one line>`. A finding whose flagged behavior a decision explicitly chooses moves to 💭 with the title annotation `[accepted-by-<ID>]` (§Design-accepted findings in `references/severity-model.md`); it keeps its severity when the code diverges from what the decision chose. Without a `design=` token, record `design decisions: not supplied` under `## Reconciliation Notes` and skip this check — never guess a design from the branch.

## Adjudication (Step 5.3)

   - Run a dimension-sweep modeled on `skills/_shared/dimension-sweep-and-checkpoint.md` (Step 3): Data model / API surface / Integration / Scope / Verification / Performance.
   - For every finding, ask: does another finding contradict this severity given the Discovery Map? If yes, note the tension.
   - Record every severity move as a title-line annotation on the affected finding (`[precedent-weighted]`, `[cascade: <kind>]`, `[subsumed-by <ID>]`). No standalone reconciliation section.

## Severity map rules (Step 5.4)

   - Interaction findings carry `I<n>` IDs and appear under the severity H2 that matches their final tier (`## 🔴 Critical`, `## 🟡 Important`, or `## 💭 Discussion` when design-accepted). The old `### Cross-Finding Interactions` sub-heading is retired — severity is the top-level grouping.
   - When an interaction finding subsumes a local finding at the root-cause level, keep the local finding only if its evidence is independently actionable; annotate the local finding's title line `[subsumed-by I<n>]`.
   - Distinct structural defects MUST remain distinct findings even when related. Specifically: a *stranded state* (entity reaches X, no exit path) and a *false-promise predicate* (TRUE branch promises unreachable behavior) are separate defects even when they arise in the same subsystem — do NOT collapse them. Collapse only when the narrative, fix, and evidence locations are identical.
   - **Cascade detection** (load-bearing — missed cascades are the biggest historical quality regression): apply §Cascade detection from `references/severity-model.md` verbatim — scan findings for its three defect triples and emit a 🔴 Cross-Finding bullet if any fires; it also mandates the prior-review cascade-reproduction check.

## Applying the verifier's tags (Step 6)

per §Verification tag semantics & application in `references/severity-model.md` (read at Step 5; re-open it if no longer in context): the tag-override check runs first, then the per-tag actions — Falsified removed + ID retired, Resolved removed as already fixed, Weakened demoted one tier + evidence rewritten, Unverifiable carried at its tier with the settling run in its `verifyNote`, Verified carried through, and the Cross-Finding edge case re-evaluated.
