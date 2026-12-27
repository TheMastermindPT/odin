---
name: design
description: Shape architectural intent and the next slice's behavioral contract in a lean design brief. Use for architecture, boundaries, or feature decomposition from a user request, brief, research, or solutions artifact. Produces documents only; use plan for scheduling existing contracts and implement to build an agreed slice.
argument-hint: "[request or brief/research/solutions path]"
shell-timeout: 10
---

# Design

Design records what must hold and where responsibilities belong. Implementation belongs in source, not in an architectural document.

## Required Contract

Read `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` before proceeding, plus `${CLAUDE_PLUGIN_ROOT}/skills/_shared/briefs-and-approvals.md` and `${CLAUDE_PLUGIN_ROOT}/skills/_shared/review-and-integration.md` for feature layout, approvals, and packet schema. Their **Intent And Brief**, **Candidate Identity**, and **States And Evidence** sections govern this skill; the core's workspace, build, acceptance, and integration rules govern any later execution.

Design is document-only: it never writes source. Approval here approves architectural intent and the slice contract, and the build too when the question asked for it (shared **Build authorization**); never candidate acceptance or integration.

The fast lane skips design: research hands off to implement, which writes the slice contract and asks once.

## Metadata

```!
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/skill-context.mjs" now git recent .odin/artifacts/research 4 recent .odin/artifacts/solutions 4
```

Copy metadata values verbatim, including the timestamp offset. A new feature uses the returned slug for its folder, `.odin/artifacts/features/<slug>_<topic>/` (the layout in **Intent And Brief**). Revising an existing flat brief, `.odin/artifacts/designs/<slug>_<topic>.md`, keeps that file.

## 1. Ground The Request

1. Read the supplied request and documents. Accept a brief, user request, research, diagnosis, or solutions artifact directly; no mandatory research-to-design pipeline.
   When it is an `intent.md` or a slice file that `odin next` calls `contract-invalid`, run `odin approve check <file>` on it, with `--slice <slice-id>` for a slice file, repair only what `invalid` lists, keep the meaning, and go to section 5, **Finalize And Present**: the developer still approves the text.
2. If intent is missing, ask what outcome the user wants. Recent artifacts are selection aids, not automatic parents or prerequisites.
3. Read repository guidance, applicable standing decisions, and the actual source at the proposed boundary and public test seam. Check relevant callers and integration points, not just the named file.
4. Verify upstream content hashes and cited source facts before inheriting commitments. A changed timestamp or branch alone is not proof of staleness. Record the conflicting evidence and reopen only affected commitments with the user.
5. Reuse valid upstream findings. Research a concrete gap in behavior, wiring, precedent, or a novel API before deciding; use targeted agents only when independent questions justify them. Verify their findings against source. When an unproven seam, API, or UI/state question needs empirical proof before locking the brief, run a time-boxed throwaway spike or standalone HTML/UI prototype under `<git-common-dir>/odin/spikes/<name>/` (outside the working tree); any temporary in-tree spike must carry `ODIN-SPIKE` in a leading comment so `odin preflight` and `odin scan` mechanically reject it if left behind.
6. List the predicted touch set (affected source and test paths) and run `odin seam-fit --paths <paths...>` (or `odin seam-fit --from <doc>` against a `## Predicted Touch Set` bullet list of backticked paths; pass `--layers <layers.json>` when an approved layer map exists). If `ripple` lists likely-also-touched files that belong in this change, add them to the predicted set and rerun `odin seam-fit` once before moving on. Keep its one-line summary for step 2 and any mechanism-scout brief.

Done when the next architectural choice is grounded in evidence and remaining unknowns are classified by whether they block it.

## 2. Resolve The Next Decision

Read and apply `${CLAUDE_PLUGIN_ROOT}/skills/_shared/dimension-sweep-and-checkpoint.md` to the current boundary and next slice.

- Record settled constraints with evidence; retain inherited user decisions without asking again.
- Ask grounded questions about material ambiguities that affect the next slice. Record the answer and its consequences in Developer Context and Decisions.
- Before the intent review, go through the results a user gets that the next contract leaves open. What the intent, an approved contract or the behavior of today answers is no question: write that answer into the contract. By day ask for the rest. In a session told the rules of the night, take the recommended option where those rules allow it, first what is small and can be undone, write it into the contract, and record each one with `odin night took ... --rests-above <yes|no>`. When the text changes after a review, have it read again.
- Put distant questions in Deferred Work with their decision trigger. They need not be settled to review today's intent.
- Confirm the architectural approach, exclusions, public seam, and next behavior with the user before stabilizing the brief.
- When research leaves an irreversible or cross-cutting choice open (one with no cheap way back, or one that more than one slice depends on), point the user to `explore` and its solutions document before settling it here; design does not invent that comparison under time pressure. Record the answer in Developer Context.
- When `odin seam-fit` returns `uncertain`, decide whether a prep refactor should come first. Ask the developer "Slice 0: prep refactor?" only when you recommend yes, before confirming the approach, and show the tripped spread metrics (areas, modules, or layers), any remaining likely-also-touched files and your reason. Otherwise ask nothing: record the `seam-fit:` line and your reason in Developer Context as your own choice, show both in the summary that confirms the approach, and go on. When you asked, record the answer in Developer Context and Decisions; if the developer declines, do not re-ask for the same predicted touch set. Pass the `seam-fit:` summary line into the mechanism-scout brief when the scout runs. If the developer chooses yes, author Slice 0 as a pin-first prep refactor whose behaviors use `Expected red: none — refactor pin`. A seam-fit trip only asks whether a prep refactor slice is worth doing; it never requires splitting a cohesive slice.
- In the normal lane (**Lanes**), when the next slice adds or changes a load-bearing mechanism (the trigger in `dimension-sweep-and-checkpoint.md`), run **Mechanism Options** there before you write that slice's Test Contract and before confirming the approach, with `intent.md` saved first (Intent, Non-goals, Constraints) and a slice file that holds only its affected paths and `## Outcomes`: an un-anchored agent proposes structurally different mechanisms, the author's choice is compared with them at this same confirmation, and the options not taken become `D<n>.R<n>` rejections for the Approach check below. A choice `explore` already compared is not scouted again. Save the run in the exact file layout its step 7 shows. Pass its state line to the intent review beside the Approach check rows; `unavailable`, `broken` and `anchored` are open questions there. Only when the developer explicitly asks for a second model for this scout (`review.cross` in `.odin/config.json` does not turn it on here: it runs the cross-model review once per feature, at deep-review), offer the cross-model scout option in **Mechanism Options** and confirm with the developer before sending the packet externally.
- In the normal lane (**Lanes**), when a decision rejects an option or settles a genuine ambiguity, run the **Approach check** in `dimension-sweep-and-checkpoint.md` and show its rows at this same confirmation. It never blocks and adds no stop: a rejection it finds stale is evidence for the "adjust a decision" answer. Pass its rows to the intent review below with each row's state unchanged. Only Verified rows count as verified upstream facts; Weakened, Falsified, Resolved, Unverifiable, structural, ungrounded and broken rows are open questions for that review.

Done when the next slice has no unresolved material ambiguity; the rest is an honest roadmap rather than invented certainty.

## 3. Write The Lean Brief

For a new feature, write `intent.md` and one slice file, `slices/<NN>-<slice_id>.md`, for the next executable slice; a later slice gets its own file only when it is refined, and stays under Deferred Work in `intent.md` until then. Name the planned later slices in order in the frontmatter of `intent.md`, on one line: `later_slices: [s2, s3]`, with the ids their files will have, without the number (`[]` when the first slice is the whole feature). `odin next` starts the design of the first one without a slice file once the slices before it are accepted; without the field it asks the developer each time. The field approves nothing and changing it keeps the approval, so keep it true when slices are added, dropped or reordered; a name may stay after its file exists. A call such as `/odin:design <feature>/intent.md s2` refines that slice: write its file under that id, numbered one after the highest `<NN>` in `slices/`, from its Deferred Work entry and what the accepted slices taught. Once `intent.md` is approved, write a new decision into that slice file: any change of `intent.md` but `later_slices` and an added line under `## Developer Context` opens its approval again and stops the whole feature. Create each file with `status: in-progress`. Include `date`, `author`, `commit`, `branch`, `repository`, `topic`, `tags`, `last_updated`, and `last_updated_by`. Set `parent` only to an actual upstream artifact; omit it for direct user input. Write `lane:` and `lane_reasons:` inherited from the research or FRD (raise-only; with no upstream lane, write `lane: normal` with `lane_reasons: ["no upstream lane"]`), and raise them when the design reveals a sensitive area or more slices; the next slice's `Lane:` line follows **Lanes**. List other sources in References.

Use these sections, keeping each fact in one authoritative place. In a feature, Next Slice and Test Contracts go in the slice file (its behaviors, `### Test Contract: <slice_id>`, Expected red, write-set, its own Developer Context and an empty `## TDD Evidence (implement)`); every other section goes in `intent.md`, with its own `## Developer Context` heading, even when empty. A flat brief holds them all.

| Section | Content |
|---|---|
| Intent | User outcome, scope, non-goals, constraints, and links to existing authoritative requirements. |
| Architecture | Ownership, boundaries, data flow, integration points, important signatures or schema shapes, and rationale with source evidence. |
| Decisions | Settled choices, rejected alternatives when material, inherited commitment references, and explicitly reopened decisions. |
| Next Slice | First two lines for the developer, in plain words: `Does: <what they get, in one plain sentence>` and `Try it: <how to see it, step by step>`. Then stable `slice_id`, behavior IDs, deliverable, affected source/test paths (the seams intent review reads; they stay out of the Test Contract), dependencies, and canonical contract references. |
| Test Contracts | Only contracts this artifact owns; otherwise file + section + exact content hash pointers to their owner. |
| Deferred Work | Later outcomes, dependencies, unknowns, and triggers for refining them; no executable phase headings. |
| Verification Notes | Relevant risks, source anchors, known baseline warnings, and evidence locations. |
| Developer Context | Decision rationale and stable evidence locations for approval/reopening records; the build authorization, when given, on its own line. |
| References | Real upstream documents, tickets, and verified source or documentation links. |

Read `${CLAUDE_PLUGIN_ROOT}/skills/_shared/test-contract-authoring.md` before authoring a contract. Apply **Intent And Brief** for its canonical structure: stable behavior IDs, one exact example per behavior, non-goals, constraints, and observable automated/manual verification. Preserve risk-bearing boundaries, invariants, and error paths; a non-behavioral exemption needs an explicit reason.

Only the next executable slice needs a complete contract. An existing contract stays at its owner; the brief links to it rather than copying Behavior entries or verification criteria. An Expected red written in a brief (optional; pins and older contracts use it) is a prediction, never evidence that a test ran.

Architecture may show an interface or data shape that resolves a decision. Keep implementation bodies, test implementations, and source-file replicas out of the document. File maps describe responsibilities, not code to transcribe.

Slice boundaries are proposals, not a permanent scheduling lock. Later splitting, merging, or reordering must preserve behavior IDs and explicitly reopen any changed commitment.

Done when a reviewer can judge the next slice without reconstructing intent from imagined code.

## 4. Review Intent

Stabilize the brief and record its body hash and the referenced contracts' hashes using **Candidate Identity**; later evidence appends are governed by the append-only check. Set `status: in-review`.

Intent review runs in the normal lane (**Lanes** table). In fast, skip steps 1–2: the approval question of step 5 presents the stabilized brief; steps 3–4 still govern any finding the user raises.

1. Dispatch `slice-verifier` with `mode=intent`, the exact `artifact_path` identity, and the next `slice_id` (for a feature, the `odin packet --mode intent --slice-file <slice file>` packet, shared **Candidate Identity**). It reviews commitments, dependencies, base guarantees, atomicity, and verified upstream facts, not hypothetical implementation correctness. Seam and oracle sufficiency (an observable Expected red, an oracle that fails on a wrong implementation, a situation the brief leaves out) belongs to `artifact-coverage-reviewer` in step 2.
2. Dispatch independent `artifact-code-reviewer` and `artifact-coverage-reviewer` agents in parallel on that same intent identity. Read `${CLAUDE_PLUGIN_ROOT}/skills/_shared/artifact-review-dispatch.md` for dispatch and evidence persistence.
3. After a review with 0 blockers, settle the small points as **Zero-blocker round** says and show them in the approval question of step 5 (`artifact-review-dispatch.md`). Otherwise present verified findings to the user, fix gaps or explicitly reopen the affected commitment, then re-record the body hash. Rerun the reviews only when one returned a blocker, as `artifact-review-dispatch.md` (section 4) says. The rerun stays inside the one intent round **Lanes** allows; if it still finds a blocker, stop with the cap choices instead of starting another intent round (in a session told the rules of the night, those rules say how many tries there are). A changed contract cannot inherit approval for the old hash.
4. Apply **States And Evidence**: unavailable, broken, failed, and passed remain distinct. Missing review or a blocker cannot be waived by filling a `resolution` cell. Hold the gate until the required evidence supports it.

Done when the required intent reviews pass on the stabilized brief, or returned 0 blockers and the fixes are saved as **Zero-blocker round** says. Ask nothing here: the user approves once, at step 5. Candidate-mode review belongs to the later real source revision.

## 5. Finalize And Present

1. Verify canonical references, intent review evidence, and next-slice completeness; keep deferred questions explicit.
2. For opt-in standing decisions, read `${CLAUDE_PLUGIN_ROOT}/skills/_shared/decision-ledger.md` and apply its promotion protocol only to entries tagged `scope: standing`, `key`, and `rule`, within authorized write scope. Feature-local choices and the shared TDD requirement are not automatic promotions.
3. First run `odin approve check <file>... --slice <slice-id> --build` with every file the approval covers in one call (`intent.md` too), and fix what `invalid` lists until it says `ask`, or `keep` (the approval holds): the record would refuse the same text after the developer's yes. Ask for the approval and the build in one question, the one that this call prints, and record the build, as **Building On The Approval** and **The Question That Records** say (`briefs-and-approvals.md`): an answer to any other question records nothing. On the user's approval, run `odin approve record <design-path> --slice <slice-id>`, one `--slice` per slice whose Test Contract this approval covers: it validates, stamps and saves the approved copy in one call. For a feature, record `intent.md` and the slice file (`odin approve record <slice file> --slice <slice-id>`), each its own call. Fix reported `error:` lines and rerun; a broken call is not a pass. A Test line the gate cannot read fails here, so rewrite it in one of the grammar's forms (`test-contract-authoring.md`, Test line grammar); `WARN` lines on other slices' contracts are already-approved text and stay as they are. Preserve the stamped `content_hash` as the final body identity. A body change during finalization that the shared append-only check does not allow reopens approval.
4. Flip `status: in-review` to `status: ready` only after the required gates pass. If finalization changed reviewed intent beyond a **Zero-blocker round** fix, re-record the body hash and re-review before the flip; if the intent round is already spent, a blocker there is a stop with the cap choices.
5. Present the path, architectural outcome, next-slice readiness, and deferred scope. `ready` means reviewed design intent, not permission to build or proof of feature completion.

**Next step:** `/odin:implement <design-path>` (for a feature, its slice file) — build the agreed next slice; implement asks for the build only when no recorded authorization covers it. Run `/clear` first, then this command, so the next stage starts in a fresh session; stop here instead if a developer decision or any other **Lanes** stop (a failed, broken, or missing gate) is pending.

**Write the handoff (a step, not part of the message):** before printing the closing message, unless a stop is pending, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/handoff.mjs" write --next "<the next-step command>" [--artifact <path>] [--slice <id>] [--lane <lane>] [--decision "<open decision>"]...`; after `/clear`, Claude Code shows it once.

Scheduling through `/odin:plan` is optional, for a multi-slice change.

## Follow-Ups

Edit the authoritative decision or contract, not a downstream copy. Update `last_updated`, `last_updated_by`, and `last_updated_note`; return affected intent to `in-progress`, record reopened commitments, and invalidate affected approvals.

Verify claimed upstream staleness against hashes and source before requesting fresh research. Research only the demonstrated gap, then repeat the checkpoint, reviews, and finalization for the changed intent. Never rewrite a contract merely to match an implementation that violated it.
