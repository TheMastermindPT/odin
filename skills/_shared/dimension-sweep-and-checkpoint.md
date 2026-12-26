# Dimension Sweep + Developer Checkpoint — shared ambiguity-resolution protocol

Shared ambiguity assessment for design. Read
`${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` first. Resolve
decisions that constrain the next slice or an irreversible commitment; retain
later questions under Deferred Work with the condition that unlocks them.
The sweep is a reasoning checklist, not a requirement to write six sections or
ask six questions on every task.

## Step 3 — Dimension Sweep

Walk current findings, inherited decisions, and open questions through the
applicable dimensions. Add migration when persisted schema changes; explicitly
identify rollback or irreversible effects before authorizing that work.

- **Data model** — types, schemas, entities
- **API surface** — signatures, exports, routes
- **Integration wiring** — mount points, DI, events, config
- **Scope** — in / explicitly deferred
- **Verification** — for each risk-bearing behavior:
  1. List boundaries (thresholds, ranges, null/empty states)
  2. List invariants (what must always be true)
  3. List error surfaces (what can go wrong)
  4. Flag as high test-risk if 3+ boundaries or 2+ invariants → queue
     as testing-strategy question for Step 4
- **Performance** — load paths, caching, N+1 risks

For each dimension, classify findings as **simple decisions** (one valid option, obvious from codebase — record in Decisions with `file:line` evidence, do not ask) or **genuine ambiguities** (multiple valid options, conflicting patterns, scope questions, novel choices — queue for Step 4). Inherited research Q/As land as simple; Open Questions filter by dimension — architectural survives, implementation-detail defers.

**Pre-validate every option** against current source and accepted constraints.
Eliminate or caveat contradictory choices. Preserve every material risk as an
applicable decision, next-slice question, or explicitly deferred obligation;
reading a file does not require inventing a decision about it.

## Step 4 — Developer Checkpoint

Use the grounded-questions-one-at-a-time pattern. Use a **❓ Question:** prefix so the developer knows their input is needed. Each question must:
- Reference real findings with `file:line` evidence
- Present concrete options (not abstract choices)
- Pull a DECISION from the developer, not confirm what you already found

**Question patterns by ambiguity type:**

- **Pattern conflict**: "Found 2 patterns for {X}: {pattern A} at `file:line` and {pattern B} at `file:line`. They differ in {specific way}. Which should the new {feature} follow?"
- **Missing pattern**: "No existing {pattern type} in the codebase. Options: (A) {approach} modeled after {external reference}, (B) {approach} extending {existing code at file:line}. Which fits the project's direction?"
- **Scope boundary**: "The {research/description} mentions both {feature A} and {feature B}. Should this design cover both, or just {feature A} with {feature B} deferred?"
- **Integration choice**: "{Feature} can wire into {point A} at `file:line` or {point B} at `file:line`. {Point A} matches the {existing pattern} pattern. Agree, or prefer {point B}?"
- **Novel approach**: "No existing {X} in the project. Options: (A) {library/pattern} — {evidence/rationale}, (B) {library/pattern} — {evidence/rationale}. Which fits?"

- **Testing strategy** (when the Verification sweep flagged high
   test-risk behaviors). The agent derives the contract from approved intent.
  Only you know whether the contract describes the right thing. A
  contract that is structurally sound but behaviorally wrong produces
  tests that pass green and ship bugs — mutation can't catch
  correctness errors.

  1. Describe what you understand the code should do, in plain
     English. No Oracle, no syntax — just "when X happens, Y should
     result." If you're wrong about the behavior, the developer
     corrects you before a single line of contract is written.
  2. Ask: "Is this understanding correct, and which of these should
     the Test Contract prove first?" The selections determine which
     behaviors anchor foundation slices vs. build on them later.
  3. Corrections become the canonical behavior list. Approvals become
     the contract's starting point.

**Critical rules:**
- Ask ONE question at a time. Wait for the answer before asking the next.
- Lead with the most architecturally significant ambiguity.
- Record each answer with its rationale. If new implementation evidence conflicts
  with it, surface that evidence and ask to reopen the decision; never silently
  change intended behavior to match the code.

**Choosing question format:**

- **`ask_user_question` tool** — when your question has 2-4 concrete options from code analysis (pattern conflicts, integration choices, scope boundaries, priority overrides). The user can always pick "Other" for free-text. Example:

  > Use the `ask_user_question` tool with the following question: "Found 2 mapping approaches — which should new code follow?". Header: "Pattern". Options: "Manual mapping (Recommended)" (Used in OrderService (src/services/OrderService.ts:45) — 8 occurrences); "AutoMapper" (Used in UserService (src/services/UserService.ts:12) — 2 occurrences).

- **Free-text with ❓ Question: prefix** — when the question is open-ended and options can't be predicted (discovery, "what am I missing?", corrections). Example:
  "❓ Question: The integration surface shows no background job registration for this area. Is that expected, or is there async processing I'm not seeing?"

**Batching**: When you have 2-4 independent questions (answers don't depend on each other), you MAY batch them in a single `ask_user_question` call. Keep dependent questions sequential.

**Classify each response:**

**Decision** (e.g., "use pattern A", "yes, follow that approach"):
- Record in Developer Context. Fix in Decisions section.

**Correction** (e.g., "no, there's a third option you missed", "check the events module"):
- Spawn targeted rescan: **codebase-analyzer** on the new area (max 1-2 agents).
- Merge results. Update ambiguity assessment.

**Scope adjustment** (e.g., "skip the UI, backend only", "include tests"):
- Record in Developer Context. Adjust scope.

## Mechanism Options (normal lane)

The Approach Check below tests the reasons for options the author already listed; it
cannot find an option nobody listed. This step looks for them before a mechanism is
settled, from an agent that was not anchored on the author's answer. It runs wherever a
slice's contract is settled in the normal lane: design, revise, and implement's
just-in-time detailing of a later slice. Review triage uses the same agent per blocker
(`artifact-review-dispatch.md` section 4).

**Trigger.** Run it only when the slice adds or changes a mechanism that:
(a) decides what reads as broken, clean, skipped or exempt (a classification, a gate
rule, an exemption);
(b) owns state or ordering across a process, file or network boundary; or
(c) fixes an output or format that is persisted or crosses a process boundary.
Otherwise record `mechanism options: not run (no load-bearing mechanism)`. A choice an
`explore` solutions document already compared records `mechanism options: not run
(explored: <path>)`. Not in the fast lane.

**When.** Run it before the slice's Test Contract is written, and before the mechanism
is written anywhere the scout can read. A contract's tables and examples describe the
author's mechanism, so a scout that reads them mostly hands it back. In a revision the
contract exists already; the order below still holds for the part that changes.

1. **One scout per slice.** Pick the slice's most load-bearing triggering mechanism (the
   one whose failure the most behaviors would show); record each other one as
   `mechanism options: not run (covered by <mechanism>)`.
2. **Write the outcomes, then build the problem packet, never the answer.** In a new
   feature, first save `intent.md` with its Intent, Non-goals and Constraints: the
   packet reads them from there. Save the slice file with its affected paths and a short
   `## Outcomes` section: what must be true for the user or the caller, each with one
   concrete input and the result they see, and the cases that must not go wrong. Leave
   out how: no file format, table, state, order of steps or name that only one mechanism
   has; list a new file by its folder when its name gives the mechanism away. Check the
   intent's constraints the same way: a limit belongs there, a chosen mechanism does
   not. A triage scout (`artifact-review-dispatch.md` section 4) writes its packet by
   hand instead and leaves the approved slice as it is. Then write down your own
   mechanism before the run: start the run's file (step 7) with `author before: <one
   line>`, or `author before: none` when you lean towards nothing yet, and pass that
   file as `--do-not-read`. It stays out of Decisions until the run is compared. The
   packet holds the intent and non-goals; the constraints and standing decisions; the
   outcomes; the seam
   as it is at the slice's base revision (quote it, with `path:line` at that revision);
   which trigger fired; and a `do not read:` list of the files the candidate or the
   draft changed. The packet never names the chosen mechanism or quotes Decisions, so
   `odin:mechanism-scout` never sees the chosen mechanism. For a feature slice, build this packet mechanically with `odin packet --mode scout --slice-file <slice file> [--base <rev>] [--trigger "<reason>"] [--seam-fit "<line>"] [--do-not-read <path>]... [--for-cross] --out <path>`; it shows `Outcomes` in place of the Test Contract, warns when it has only a contract to show, drops `Architecture`, `Decisions`, `Approach`, `Chosen mechanism`, `Developer Context`, `TDD Evidence`, and `Already rejected` at every heading level, emits repo-relative paths only, and with `--for-cross` runs the pre-send secret, personal-path, and `ODIN_PRIVATE_TERMS` gate before writing anything (exit `2`, `{ file, line, rule_id }` only on any hit).
3. **Dispatch one `odin:mechanism-scout`** with that packet. When `data.model` names a
   model (`next` says it too), pass it as the Agent tool's `model`; when it is `null`,
   pass none, and the agent's own model counts. It returns `OPTION` rows
   and `options: <k>`, with `fewer than two real options: <why>` when that is the honest
   answer, and `anchored: <what it saw>` when the packet or the code showed it the
   chosen mechanism anyway.
3b. **Optional cross-model scout (opt-in, human-approved).** A mechanism scout runs it only when the developer explicitly asks for a second model for that scout. `review.cross` in `.odin/config.json` does not turn it on here: it runs the cross-model review once per feature, at deep-review. Ask the developer before sending the packet outside this session. Once approved, build the scout packet with `--for-cross` (pre-send gated) and choose one path: (a) **T3 Code**: fetch the answer JSON Schema with `odin cross schema --role scout`, pass the gated scout packet and schema to a read-only `delegate_task` child on the other provider (for example Antigravity), save its JSON reply, and run `odin cross ingest --role scout --file <reply.json> --rev <base> --provider <p> --model <m>`; or (b) **headless CLI**: run `odin cross run --role scout --packet <packet.md> --rev <base>` (pass `--driver <name>` only when the developer explicitly asked for a second model in this session while `review.cross` is off; never pass `--driver` unasked; note `--base` is for `--role review` only; the pre-send gate checks packet and prompt for secrets and personal paths before spawning `agy` in a detached worktree at `<base>`). When an `agy` or `odin cross` call fails or returns `unavailable`, report it at once as `unavailable` under step 6 and move on; never retry it in a loop. Treat `unavailable` (when all drivers failed, note its T3 pointer without looping; when config is off and no `--driver` was requested, ask the developer) and `broken` (tampered worktree, bad schema, escaping path) as distinct open states under step 6, never as "no alternatives". Save the normalised JSON beside `mechanism-options-<n>.md` as `mechanism-options-<n>-cross.json`; its `options` rows, `anchored`, and `fewer_than_two_reason` follow the same comparison and honesty rules as `odin:mechanism-scout`.
4. **Compare, then decide with the developer.** Put the author's mechanism beside the
   options at the checkpoint: which failure cases each one has, and what switching
   later costs. An option that beats the author's mechanism on a behavior's example is a
   question for the developer, never a silent swap.
5. **Record the options not taken as rejections.** Each becomes `D<n>.R<n>` under its
   decision, with the reason and its failure case; its citation is the option's
   `fails at:` location, the place the failing input shows the risk. The `grounding:` is
   context only, because it shows the option working, not the risk. When the author's own
   mechanism is dropped, it becomes a rejection the same way. A row with
   `fails at: n/a` gets one of two labels, decided by its `fails when:` scenario. When the
   scenario names no seam in this repository (a concrete operational or external failure,
   such as two parallel git merges conflicting), the rejection is `structural: no code
   location`. When it makes a claim about this repository's code that has no
   `path:line`, it is `ungrounded: no citation`. The scout's row says which: it writes
   `n/a` only for the first; the author applies the same test to a rejection they add.
   Neither label is ever verified: both stay open questions for the next intent or
   candidate review. In design, the Approach Check verifies the other rejections;
   elsewhere they go to the next intent or candidate review as open questions, never as
   verified facts.
   Once the Test Contract is written (in a revision, the revised one), delete
   `## Outcomes`, because the contract then owns it, and replace any folder that stood in
   for a new file with that file's path.
6. **Keep the states distinct, and show them.** No dispatch possible: `mechanism options:
   unavailable`. When the agent type is not found, the session most likely started before
   the agent was added (agents load at session start): write `mechanism options:
   unavailable: restart the session to load new agents` and tell the developer so.
   Leave that run's file with only its `author before:` line: it reads as a run with no reply. No parseable `options:` line, a count that differs from the `OPTION`
   rows, or a row without its failure case, `fails at:`, switch cost or grounding:
   `mechanism options: broken: <what is missing>` — never read as "no alternatives". An
   `anchored:` line: `mechanism options: anchored: <what it saw>`; its rows are shown
   but marked as possibly anchored. Every state goes in the checkpoint summary's
   `Mechanism options:` line and to the intent review beside the Approach check rows.
   It never blocks by itself; `unavailable`, `broken` and `anchored` are open
   questions there, never a clean result.
7. **Save each run on its own.** Write the raw rows to the slice's
   evidence folder (the layout in `candidate-workflow.md`): for a feature slice
   (`.odin/artifacts/features/<slug>/slices/<NN>-<id>.md`),
   `.odin/evidence/features/<slug>/slices/<NN>-<id>/mechanism-options-<n>.md`; for a flat
   design brief,
   `.odin/evidence/<design-slug>_<topic>/mechanism-options-<slice-id>-<n>.md`. `<n>`
   counts this slice's runs; reference that path from Developer Context. A later run
   never overwrites an earlier one. Once the developer picks a mechanism, append two lines to that file. First `chosen: OPTION <n>` when the mechanism picked is one of the rows, the author's own included, or `chosen: author` when it is none of them. Then write what the run changed, as `outcome: kept`, `outcome: improved: <what the scout brought>`, `outcome: switched` (the author's mechanism was dropped) or `outcome: first choice` (`author before: none`). An option that is the author's own mechanism is `kept` or `improved`, never `switched`, and still gets `chosen: OPTION <n>`: with `chosen: author` every row reads as rejected, the mechanism in use too. `odin packet` surfaces the unchosen rows as already-rejected memory for future slices touching their `fails at:` paths.

   **The exact file layout.** The `author before:` line and a blank line come first. The
   scout's reply goes in unchanged, its rows and the lines after them, then a blank line
   and `model: <model>`: the one you passed to the Agent tool, or the agent's own
   (`model:` in `agents/mechanism-scout.md`) when you passed none. The `chosen:` line and
   the `outcome:` line come last. No heading, no other
   prose and no reason after the choice: a reason belongs in the decision's
   `D<n>.R<n>`. `odin packet` still reads the rows that parse, names anything else in a
   diagnostic, and flags any other layout as malformed in `Already rejected`. Each
   `fails at:` is one `path:line` or `n/a`. A reply of `options: 0` goes with
   `chosen: author`. For example:

   ```text
   author before: a lock file per cart

   OPTION 1 | lock file per cart | fails when: two requests add at once -> the second add is lost | fails at: src/cart.ts:42 | switch cost: one new module | grounding: src/queue.ts:10
   OPTION 2 | compare-and-set on a version field | fails when: an old client sends no version -> every add is refused | fails at: src/api.ts:18 | switch cost: a schema change | grounding: optimistic locking
   options: 2

   model: opus
   chosen: OPTION 2
   outcome: switched
   ```

   Save the scout's packet beside it as `scout-packet-<n>.md` (for a flat brief,
   `scout-packet-<slice-id>-<n>.md`), never inside it.

## Approach Check (design, normal lane)

The checkpoint is where a better approach can still change the outcome, so test the
reasons behind the alternatives this design turned down. Run the check only when a
Decision rejects an option or the developer settled a genuine ambiguity; inherited
decisions are checked too (their evidence is re-grounded, the developer is not
re-asked). Otherwise record `approach check: not run (no rejected options)`.

1. **Build the claims in memory.** Give each rejected option an ID `<decision>.R<n>`
   and resolve its cited evidence to `path:line` plus a verbatim quote (a `research §N`
   cite is the `### N.` heading of the parent research artifact). Give each accepted
   residual risk (`Residual risk:`, "accepted residual risk", in Decisions, Verification
   Notes or Developer Context, upstream included) an ID `RR<n>`. A rejection with no
   cite, or a cite that does not resolve (an external log, a missing section), is shown
   as `structural: no code location` (its failure names no seam in this repository),
   `ungrounded: no citation` (a claim about this repository's code with no `path:line`)
   or `unresolvable cite: <token>`, never as verified.
2. **Ask two questions as claims**, in one `claim-verifier` dispatch:
   - (i) per rejection: "Rejecting `<option>` is grounded: `<cited evidence>` shows `<the risk it defends against>`."
   - (ii) per rejection and accepted residual that share a seam or owner, with the ID `<decision>.R<n>~RR<m>` (for example `D2.R1~RR1`) so every claim has a unique ID: "The risk defended by rejecting `<option>` is no easier to exploit than accepted residual `<RR>`." When no residual shares a seam, write one line: `(ii): no accepted residual shares a seam`.
   Verified means the rejection stands; Weakened shows a narrower reason; Falsified or
   Resolved (the reason no longer holds, or its risk is already fixed) and an
   inconsistent pair are reasons to reopen; Unverifiable carries the run that settles it.
3. **Show the rows in the summary below**, at most 5, with "+N more" pointing at the
   saved file. The check never blocks and adds no stop: its stale rejections are
   evidence for the "adjust a decision" answer the developer already has.
4. **Keep the states distinct.** No dispatch possible: `approach check: unavailable`.
   Fewer or malformed rows than claims: `approach check: broken: <n> of <m> rows` — a
   missing row is never read as Verified, and a duplicate or unknown row ID counts as malformed. Save the claims and the raw `FINDING` rows to
   the design's own evidence folder (the design body does not exist yet): for a feature,
   `.odin/evidence/features/<slug>/intent/approach-check.md`; for a flat design brief,
   `.odin/evidence/<design-slug>_<topic>/approach-check.md`. Reference that path from
   Developer Context.

**After next-slice blockers are resolved**, present a brief summary (under 15
lines plus at most 5 approach-check rows), including remaining deferred questions
rather than implying all future work is decided:

```
Design: {feature name}
Approach: {1-2 sentence summary of chosen architecture}

Decisions:
- {Decision 1}: {choice} — modeled after `file:line`
- {Decision 2}: {choice}
- {Decision 3}: {choice}

Scope: {what's in} | Not building: {what's out}
Files: {N} new, {M} modified

Mechanism options (advisory): {OPTION rows with the author's mechanism beside them and the outcome, or not run (…) / unavailable / broken: … / anchored: …}
Approach check (advisory): {rows like "D2.R1 Verified — research §5 still shows barging (path:line)", or the not-run / unavailable / broken state}
```

Use `ask_user_question` when approval is not already explicit. Ask whether to
accept the stated intent, adjust a decision, or change scope. This checkpoint
approves document content only. The build is asked later, with the approval of the
slice contract (`candidate-workflow.md`, **Build authorization**).
