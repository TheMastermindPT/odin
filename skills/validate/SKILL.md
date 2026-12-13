---
name: validate
description: Audit a candidate revision or an integrated tree against approved behavioral contracts, TDD evidence, independent reviews, and human decisions. Use for a slice checkpoint or final combined validation.
argument-hint: "[brief-design-slice-or-plan-path] [candidate or integrated scope]"
allowed-tools: Read, Write, Bash(*), Glob, Grep, Agent, ask_user_question, mcp__codescene__pre_commit_code_health_safeguard, mcp__codescene__code_health_review
shell-timeout: 10
contract:
  produces:
    kind: produces
    meta:
      artifactKind: validation
    data:
      type: object
      properties:
        status:
          enum: [in-progress, in-review, ready]
        verdict:
          enum: [pass, fail]
  consumes:
    reads:
      plans: {}
      designs: {}
      features: {}
    meta:
      world: working-tree
---

# Validate

## Read First

READ `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` before validation or resume. It owns the brief/test contract, workspace preservation, candidate and contract identity, exact review input and dispatch, project gates, human acceptance, and integration consent. Audit those rules rather than inventing a second workflow.

Validate is read-only for source, tests, plans, approval records, and existing evidence. Its only authored document is a fresh validation report and that report's hash stamp; the re-prove helper's log and report under the git dir are scratch output, not documents. Run checks in a way that preserves the candidate; report fixes for implement instead of editing tests or source, including during mutation analysis. Reviewers are read-only too.

## Input and Metadata

`$ARGUMENTS` names a brief, design, slice, or plan plus the candidate or integrated scope to audit; for a feature (shared **Intent And Brief**), its `intent.md`, and each slice in scope is audited against its own slice file. A full plan is not required. If input or scope is ambiguous, ask which approved contract and exact revision to validate; session history does not establish identity.

With no artifact path in `$ARGUMENTS`, resolve one through `odin status --resolve` (shared **Intent And Brief**).

```!
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/skill-context.mjs" now git
```

Use these values for report metadata, not as a substitute for candidate identity. Resolve repository paths from the actual candidate workspace.

## 1. Verify the Audit Target

On start and resume, read the approved artifact and every referenced document. Verify managed Odin artifacts' recorded `content_hash` with `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <absolute-artifact-path> --root <repository-path>` without `--stamp`. Verify referenced plain documents by their hash, without requiring artifact frontmatter on them, and run the shared append-only check against the approved copy. A failed check, a missing approved copy, or a mismatch is a blocker; validation never repairs an input hash.

Verify the current `candidate_revision`, repository, slice ID, accepted predecessor `base_commit`, and evidence against the shared identity contract. Keep the original integration target separate from that base. Verify the complete candidate representation and current state before and after checks; a branch name or tracked-only diff is insufficient. If there is no verified candidate, report **blocked** with `verdict: fail`, even if the input documents are ready. Missing git context does not justify a file-inspection-only pass.

Read historical plan fences as historical proposals, not implementation truth. Old checkmarks, old reviews, and prior green reports are claims to re-verify against this contract and revision. Limit conclusions to the declared audit scope; list untouched pending or deferred slices separately.

Completion criterion: an approved contract and immutable candidate identity match the actual audit target, or the report names the blocker without claiming validation passed.

## 2. Audit Behavior and Reviews

For each behavior, verify its test exists (named by the contract, or titled with the behavior ID) and asserts the approved example. Check recorded commands and results show the expected red observed before implementation, then green, tied to this slice and contract. Missing red evidence is a failing proof gap, including for pre-TDD work; never invent an exemption because code already exists. Check explicit exemptions against actual project rules.

Re-prove red for each slice commit in the audit scope, in every lane: in the candidate workspace, from the test runner's root (the folder its report's test paths are relative to), run `odin reprove-red --commit <slice-commit> --test <path>::<name>... [--link <dependency-folder>]... -- <test-runner> <args>` (`odin reprove-red --schema` prints its output shape). It runs the slice's changed tests on the slice's base in a scratch copy and never touches the candidate. Take each call from the slice preflight's re-proof lines (for a feature slice, `data.reprove` of `odin preflight --slice-file <slice file>`; for a flat brief, the `reprove:` lines of `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/slice-preflight.mjs" --artifact <brief>`) and pass it unchanged: each line is already quoted for the Bash tool's POSIX shell, so a test title with spaces stays one word. Run each one as `odin reprove-red --repeat 2 <preflight line>` by default: `--repeat` goes first, so it stays ahead of `--`, and each run starts from a fresh scratch copy with its own log and report, so a red that shows only sometimes is caught. Use `--repeat 1` (or leave it out) only for a genuinely expensive suite, and record that reason in the TDD evidence. When the preflight says `reprove lines need a runner`, append `-- <runner>` with `{report}` and `{tests}` in its arguments yourself, as an executable with arguments, not a shell string (for vitest: `node node_modules/vitest/vitest.mjs run --reporter=junit --outputFile={report} {tests}` with `--link node_modules`; for Playwright: `--env PLAYWRIGHT_JSON_OUTPUT_FILE={report} -- node node_modules/@playwright/test/cli.js test --reporter=json {tests}` with `--link node_modules`, from the Playwright config's folder; for pytest: `.venv/bin/python -m pytest --junitxml={report} {tests}`, or `.venv/Scripts/python.exe` on Windows, with `--link .venv`, never with `-I` or `-S`, which stop Python from loading the import guard). Pass one `--test <path>::<name>` per contract test; skip a test whose contract says `Expected red: none — pin`, since it must already pass. Pass an `it.each` test by its title as written in the test file, placeholders included (`%s`, `$name`). When a behavior's Expected red names a revision other than the slice's parent (a revision note's `at <sha>`, often an amended-away candidate), re-prove that behavior's tests in a separate call with `--base <revision>`, one call per such revision, and leave those tests out of the call on the slice's parent. When the slice spans several commits, pass `--commit <its last commit> --base <the commit the slice started from>`, as the preflight lines already do. A named revision that no longer resolves is reported as `not re-provable: red at <rev>, revision missing`. Copy each named test's `bucket` and `reason` from `data.tests` into the TDD audit beside the behavior's Expected red (the reason is the failure's first line; for a `.py` test that fails to load, its last pytest `E` line, such as the `ImportError`; for a Vitest or Playwright spec that fails to load, its load error, such as `Cannot find module '../src/cart'`); validate does not judge whether a failure reason matches the Expected red, and leaves that reading to the human, for a `failed-import` test too. A `failed-import` test is an import red in both forms: in Python an import of a module or a name the slice adds; in Vitest or Playwright a spec that cannot load only because the module it imports resolves to a file the slice adds (or a native ESM missing export of a name the slice adds to that file). Every other load failure — a missing package, a syntax error, an unresolved alias, a module that exists at the base — stays `failed-to-load`; `data.load_errors` names each file that failed to load and why, and a `diagnostic: not overlaid: <file>` line names support code (a non-test `.py` file other than `conftest.py` under the test tree, or a non-test JS/TS code file outside `__mocks__/` under a fixture, e2e, testing, or mock folder or a non-`src/` test tree) that ran at its base version. When a slice's tests depend on a new or updated shared test helper that the commit changed (listed as `not overlaid`), re-run with `--support <path>` (repeatable; restricted to changed test-support files for the run's language, never production code under `src/`). Record every overlaid path from `support:` / `data.support_overlaid` in the TDD audit and verify the overlaid helper is pure test wiring and did not itself cause a false red. For a non-Python whole-file run (no `--test`), any non-import load failure makes the whole run outcome `failed-to-load` (`changes-required`, exit 1, never `flaky` under `--repeat`), with `data.load_errors` naming each file and why. Re-proved red never fails validation on its own, and an `acceptable` verdict (every named test `failed` or `failed-import`) needs no question. Every other verdict — `changes-required`, `uncertain` or `broken` (exit 2: keep its `diagnostics`), or a revision that is not re-provable — is reported under its own name, with its buckets, outcome or diagnostics, never as red and never as a pass, and becomes one developer question per slice via `ask_user_question`: accept it with a recorded reason, or send the slice back to implement. Record the answer and its reason in the TDD audit. `uncertain` is never proven: when `data.rerun` is non-empty, pytest or Playwright stopped before running those tests, so re-prove each listed call separately and count only those calls' verdicts for them; when `data.rerun` is empty and diagnostics report `child import record incomplete`, a Python child process exited without `atexit` (partial module list, with no checkout leak seen in recorded lines), so keep it in the slice's developer question for the developer to judge whether the child could have imported checkout code. A `flaky` test or outcome is never proven either: the test was red in some runs only (`data.tests[].runs` lists each run's bucket), so its verdict is `changes-required` and it becomes the slice's developer question like any other. A `broken` reason of `imported from the checkout: <path>` means the project's editable install reached the checkout instead of the base. Deep-review fix commits are not re-proved; record that as known risk. A slice that ended as a frozen snapshot has no commit to pass: report it as `not re-proved: no slice commit`, never skipping it; it joins the developer question like any other outcome that is not `acceptable`.

Check cross-slice proof preservation from `odin preflight`'s `data.earlier_proofs` (for a feature slice, and across every accepted slice in final combined validation): run every `touched` test's `rerun` command against the candidate or integrated tree and confirm it passes green with a recorded `- Touches <slice-id>: <file> [:: <test>] — <reason>` entry in TDD evidence. Any `lost` earlier proof, unacknowledged `touched` proof, or failing/unrun `rerun` command blocks validation (`verdict: fail`); a lost proof routes to `/odin:revise`, never to a waiver.

For any `refactor pin` behavior (`Expected red: none — refactor pin`), run every `data.reprove_pin` call (`odin reprove-red --expect green ...`) to prove the characterization test already passes against the pre-refactor base, and confirm the same test passes green at the candidate. A failing, flaky, skipped, or missing pin run blocks validation (`verdict: fail`).

Verify the separate review/refactor gate followed minimal green. Match every independent review to the current contract identity, candidate revision, and accepted predecessor base through the shared review input; a contract change that passes the shared append-only check keeps a review valid only as **Candidate Identity** allows. When fresh review is needed, dispatch with `mode=candidate` through the shared dispatcher, not a generic analysis prompt. Verify blockers are resolved and every later edit has fresh tests and reviews; stale reviews cannot approve a changed candidate. A mandatory reviewer intentionally kept from the prior candidate under the zero-blocker candidate pass (`artifact-review-dispatch.md`), with the unreviewed delta recorded as residual risk and the affected reviewer(s) fresh on the current revision, satisfies this match.

Run the approved automated checks using actual project commands and required runtime proof. Apply project gate rules and the shared **Available Quality Checks**, retaining available test-quality lint, CodeScene, and applicable mutation checks unless an explicit permitted exception is recorded. Absent tools are `unavailable`; invocation or parse failures are `broken` with diagnostics. Optional checks may remain unavailable, but a required gate in either state blocks validation. Required gates cannot be silently waived by this skill or by a general acceptance message.

Mutation runs once, on the final candidate after the last review round's fixes or after the developer ends reviews; a run on an earlier candidate never counts for a later one. Validate reuses a recorded mutation run only when it ran on the revision being validated; otherwise it runs mutation once on that revision. For mutation runs, report surviving mutants and the observed evidence for a real gap versus an equivalent mutant. Route required fixes back to implement; validate does not strengthen tests or modify source. Re-check candidate identity after all commands. If a check changes the candidate, stop and report the drift; do not restore user files or issue a pass on the stale revision.

Record manual/runtime criteria as verified only with evidence; otherwise show the outstanding work. Required missing proof blocks the applicable validation scope.

## 3. Separate Acceptance and Integration

Report technical validation and human acceptance separately. Passing tests or reviews is not human acceptance. Verify any acceptance refers to the exact contract and candidate revision; if the acceptance the slice's lane requires is absent, report awaiting acceptance and prevent advancement even if candidate technical validation passes. Acceptance follows the slice's lane (shared **Lanes**): a normal slice without its own acceptance blocks advancement: for a feature slice with a committed candidate, `odin status` must show it `accepted`, and `awaiting`, `void`, `broken` or no acceptance state all block (for a flat brief or a frozen snapshot the acceptance stays in `## Developer Context` and `odin accept` is not run); in fast, slices chain on passing gates and the human accepts the combined result once before integration. A feature slice accepted before these records existed shows no state: when its written evidence shows the developer accepted this exact commit and contract, run `odin accept <slice-file> --commit <accepted commit> --evidence <path:line>` without asking again; with no such evidence, ask.

For final combined validation, verify separate integration authorization for the accepted candidates and target. Perform integrated-tree validation against all accepted slice contracts and combined project gates, with the resulting tree's exact identity recorded separately from each candidate. A pass for the last slice cannot prove the combined result. Validate never merges or grants consent; missing authorization, an included normal slice without its acceptance, a combined result without its acceptance (which covers the included fast slices), or missing integrated proof blocks a final pass.

## 4. Write and Finalize the Report

Read `templates/validation.md`. Create a fresh report under `.odin/artifacts/validation/<slug>_<topic-kebab>.md`, using the Metadata timestamp/author and the approved artifact as `parent`. Fill every section with observed facts or an explicit unavailable/blocked/not-applicable reason. Preserve old reports; do not append findings into or rewrite their evidence. Record identity, reviews, and decisions as references, not raw dispatch logs.

Keep `status: in-progress | in-review | ready` as document lifecycle and `verdict: pass | fail` as technical proof for the declared scope. `status: ready` means the report is finalized, not that the candidate is accepted or the whole scope shipped. State workflow blockers separately from the verdict so a technically passing candidate can still await human acceptance or integration consent.

Set `verdict: pass` only when the declared scope has a verified candidate, matching approved contract, complete TDD proof or valid exemptions, fresh reviews the lane requires, passing required gates, and no action-required gaps. A final combined pass additionally requires verified acceptance, integration authorization, and integrated results for the full declared scope. All other cases are `verdict: fail`; name whether blocked, broken, or failed, without extending the verdict enum. Optional diagnostics retain their real state even when non-blocking.

Finalize only the new report: run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <absolute-report-path> --root <repository-path> --finalizing --stamp`. Correct report-format defects only, then re-run the validator. Verify the final `content_hash` without `--stamp`. Input/source/test defects remain findings for their owning workflow.

Return the report path, scoped verdict and blockers, human acceptance and integration state, and remaining scope. Local fixes return to implement for tests and fresh reviews; intent changes return to revise. A pass starts no commit or integration by itself.

**Next step:** `/odin:pr <target-branch> design=<design-path> validation=<report-path>` (for a feature, `design=` is its `intent.md`) — open the feature's one PR with its summary once this report's verdict is `pass`; the push and the PR always need the developer's approval. Deep-review and validate run once over the whole feature's range after its last authorized slice (normal: after that slice's human acceptance). Run `/clear` first, then this command, so the next stage starts in a fresh session; stop here instead if a developer decision or any other **Lanes** stop (a failed, broken, or missing gate) is pending.

**Write the handoff (a step, not part of the message):** before printing the closing message, unless a stop is pending, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/handoff.mjs" write --next "<the next-step command>" [--artifact <path>] [--slice <id>] [--lane <lane>] [--decision "<open decision>"]...`; after `/clear`, Claude Code shows it once.
