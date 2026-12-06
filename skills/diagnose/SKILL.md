---
name: diagnose
description: "Find and prove the root cause of a hard bug, a broken or flaky test, or a performance regression before anything is fixed: reproduce it, test competing hypotheses, narrow with probes, then fix a fast-lane change at once or route the fix on. Use when something is broken, failing, flaky, crashing or slower than before and the cause is unknown — 'why is X failing', 'this test is flaky', 'it got slow after the upgrade', 'debug this error'. NOT for understanding how working code works (research), building approved slices (implement), reviewing a change (deep-review), or auditing a candidate against its contract (validate)."
argument-hint: "[symptom, failing command or test, or issue]"
allowed-tools: Read, Edit, Write, Bash(*), Glob, Grep, Agent, ask_user_question, mcp__codescene__code_health_review
shell-timeout: 10
---

# Diagnose

A diagnosis ends in one proven root cause per symptom: a `file:line` plus the observation that proves it. Fixing is a separate step the developer chooses.

- Never patch blind: no source edit before a repro and a proven root cause.
- Record `git status --porcelain` before the first command.
- Redact secrets (tokens, auth headers, passwords) as `<REDACTED>` in output and in the artifact; build repro commands from environment variables, never literal secrets.

## Input

`$ARGUMENTS` — the symptom: a failing command or test, an error, a slow path with its metric, or an issue. When it is empty, ask for the symptom and where it was seen, then wait.

## Metadata

```!
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/skill-context.mjs" now git
```

## 1. Reproduce

Check **Situations** first: a flaky failure, a performance regression, a skipped repro and a dirty tree each change this step.

Reproduce first: observe the actual failure before editing any source file. Record the exact command, input, observed error or metric, and exit code — the repro.

If it cannot be reproduced, say so and stop, or ask for the missing input (environment, data, revision). Never guess-fix.

Done when the failure has been observed in this session.

## 2. Competing Hypotheses

Read the real failing path, from the repro's entry point to the failure. When the area is broad, dispatch read-only agents in parallel with the repro (never your favoured cause): `odin:codebase-analyzer` to trace the failing path, `odin:integration-scanner` for what calls or wires into it, and for a regression `odin:precedent-locator`, or `git log` / `git bisect` between the good and bad revisions.

Name 2–3 competing hypotheses. Each states the cause, where it lives (`file:line`), and the falsifier: the observation that would prove it wrong.

Done when every hypothesis has a falsifier you can observe.

## 3. Probe

Run minimal probes, cheapest falsifier first: a logged value, a narrowed input, one test, a bisect step. Probes are read-only or scratch-only (a scratch copy, or temporary logging tagged `[DEBUG-<id>]`); never commit them. Mark each hypothesis falsified, with the observation, or standing.

Done when one root cause is proven — `file:line` plus observed evidence that explains the repro — and the others are falsified. Two standing means probe again; none standing means back to step 2.

## 4. Developer Checkpoint

Classify the proposed fix with its regression test: `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/lane.mjs" --paths <fix files> <regression test file> --slices 1`.

Show the repro, the proven root cause, the falsified hypotheses and why, the proposed minimal fix, the regression test, and the lane output. Ask with `ask_user_question` which exit to take:

- (a) **Fix now** — offered only when the lane result is `lane: fast`. A `normal` or broken result removes this option; keep a broken call's diagnostic. **Situations** remove it too. State in one sentence what the fix touches: choosing (a) is the developer's confirmation of the fast lane (shared **Lanes** in `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md`).
- (b) **Route to implement** — the fix is bigger than fast: `/odin:design <diagnosis path>` writes the fix slice's contract, then `/odin:implement` builds it, with the diagnosis as input.
- (c) **Escalate** — the root cause is a deeper architectural flaw: `/odin:design <diagnosis path>` to reshape the boundary, or `/odin:discover` when the expected behavior itself is unclear.
- (d) **Stop** with the diagnosis only.

When the architecture blocks a real regression test at the true bug seam, report `no test seam` — never a shallow mock test — and route to (c), or to (b) with a prep seam refactor.

## 5. Fix Now (exit a)

Work in the fast lane's workspace (shared **Lanes**). Write and edit source and test files with `Write` and `Edit` (never shell heredocs: some shells strip backslashes and corrupt escapes).

1. Write the regression test and run it: show it red, failing for the proven root cause. A red for any other reason is no proof.
2. Write the minimal fix.
3. Run the regression test green, then the original repro.
4. Re-check the lane on the real diff: `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/lane.mjs" --working --slices 1` from a clean start, or `git diff --numstat -- <fix files>` on a dirty tree. More than 150 lines, an unplanned file, or a not-fast kind: stop and route to (b). A normal-lane change never finishes through (a).
5. Run the repository's checks (tests, types, lint, CodeScene where available).
6. Check probe cleanup: `rg -n "\[DEBUG-" <touched paths>` finds nothing, and `git status --porcelain` shows only the start state plus the fix and its test.

Verify after the fix: the original repro now passes, and the regression test was red before the fix and green after. Missing either means not fixed. **Situations** set the verification for a flake, a regression, a test-only fix and several causes.

Commit only on the developer's explicit confirmation (`/odin:commit`); never auto-commit.

## 6. Diagnosis Artifact

Required for (b) and (c), optional for (a) and (d). Read `templates/diagnosis.md` and write `.odin/artifacts/diagnoses/<slug>.md` (`<slug>` is `now.mjs`'s slug plus `_<topic>`), or `.odin/artifacts/features/<slug>/diagnosis.md` only when the diagnosis belongs to an existing feature. Fenced excerpts stay at 10 lines or fewer: signal lines only.

Flipping to `status: ready`, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <path> --root <repo> --finalizing --stamp`; fix what it reports and rerun until it passes. Leave `status: in-progress` only on an unresolved stop.

## Situations

**Flaky or intermittent.**
- A single passing run never counts as "can't reproduce".
- Amplify: a repeat loop of N runs, parallel runs, pinned RNG seed, time and locale, narrowed timing windows. Record the rate (`fails 7/20`).
- Bounded amplification at 0/N: stop as unreproduced, list every attempt, and ask for logs, environment access, or permission for temporary instrumentation. No hypotheses, no fix.
- Verify a fix with the same amplified loop at 0/N, never a single run.

**Performance regression, no failing test.**
- The repro is a repeatable benchmark or timing harness: command, input, warm or cold state, N samples with median and p95, or a profiler or query plan, against a baseline commit or target.
- No scattered debug logs: they distort the timing.
- Verify a fix with the same harness and report the before→after numbers. Add a deterministic count or structural regression test (queries, calls, allocations) where a seam exists; never a wall-clock timeout test.

**Dependency or environment cause** (OS, runtime, venv, upstream package, env var).
- Prove it with outside or environment evidence: versions, an isolated repro, or `odin doctor`.
- (a) is not offered for machine or environment fixes. Never change the global environment unasked; give exact remediation steps under (d).
- A repo-side pin, manifest, CI, container or env-file change reads `normal` in the lane: route it to (b).

**Test- or fixture-only fix** (reads `fast`).
- Show spec or contract evidence that production behavior is correct and the test or fixture is the bug. Label the checkpoint "test/fixture-only fix (no production change)" for the developer to confirm.
- Verify: watch the bad test fail (or the flake reproduce) before the edit, apply the minimal fix, go green, run the suite. No fabricated production regression test, and no red re-proof expected when production code is unchanged.

**Developer asks to skip the repro.** Honour it, downgraded:
- Mark the session `static analysis only — repro skipped by developer`.
- Label every explanation `unproven hypothesis`, with the command that would prove or falsify it.
- (a) is disabled. Offer only: run the repro next, (b) or (c) with the hypotheses flagged unproven, or (d).

**Dirty working tree.**
- Never run checkout, reset, stash or bisect on a dirty tree. Compare against HEAD in a temporary worktree or scratch copy, and remove it afterwards.
- Tag every debug probe `[DEBUG-<id>]` and remove only your own probes; never `git checkout -- .`.
- (a) never sweeps unrelated dirty edits into the fix. A planned fix file with unrelated dirty hunks is flagged at the checkpoint: isolate the fix, or route to (b).

**Several root causes.**
- Prove each separately (`file:line` plus evidence) and list them separately at the checkpoint.
- Run the lane check on the union of the planned paths of the causes chosen for (a). Past fast, or more than one slice, disables (a) for that bundle: fix one fast cause and route the rest, or route all to (b).
- Verify by rerunning the ORIGINAL un-minimised repro, so a masking second cause cannot slip past.

## Close

Report the repro, the root cause, the exit taken, and for (a) the red and green evidence and the check results.

**Next step:** `/odin:design <diagnosis path>` after exit (b) or (c); (a) and (d) end here. Run `/clear` first, then this command, so the next stage starts in a fresh session; stop here instead if a developer decision or any other **Lanes** stop is pending.

**Write the handoff (a step, not part of the message):** Write the handoff only after (b) or (c) with a finalized artifact; never after (d) or an unresolved stop. Run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/handoff.mjs" write --next "<the next-step command>" --artifact <diagnosis path>`; after `/clear`, Claude Code shows it once.
