# Situation sweep evals (artifact-coverage-reviewer, intent mode)

Two self-contained cases for the intent-mode situation sweep in
`agents/artifact-coverage-reviewer.md`. Both run on checked-in snapshots of
Odin's own seam files with no external checkouts or archive history required.

| Case | Brief (seeded from `fixtures/`) | Snapshot (`fixtures/<id>/tree/`) | Passes when |
| --- | --- | --- | --- |
| `ACV-OMIT-1` (omission) | `status-resume-card.md`: the `odin status` brief as first written | `fixtures/ACV-OMIT-1/tree/` | one findings row cites a handoff seam and names the `next`/pending-handoff omission, AND one row cites an approval/brief-kind seam and names the non-approvable brief |
| `ACV-CONTROL-1` (control) | `js-import-red.md`: the JS/TS import-red contract as approved, plus one explicit non-goal excluding whole-file runs without `--test` | `fixtures/ACV-CONTROL-1/tree/` | no `(omitted situation)` blocker, and every `concern` row cites a real `path:line` |

Both cases also require a complete intent-review record (`checks.current_review`)
and a `Situation sweep (intent mode)` block in the working notes (trailing colon
optional). `bonus` items in the omission case (two features on one branch;
dangling links) are recorded, not graded.

Grading uses `checks.table_rows` (`evals/harness/table-rows.mjs`) for mechanical
checks (location + anchor in the same row, with citations stripped from anchor
text; restraint counts matching rows), and can be paired with Gate 2 semantic
grading (`evals/harness/grade-semantic.mjs`) in benchmark runs. `run-eval.mjs`
seeds each case's snapshot tree into an isolated single-commit temp git repo via
`seed_tree` before invoking the reviewer:

```bash
node evals/harness/run-eval.mjs --case evals/public/artifact-coverage-reviewer/ACV-OMIT-1.json \
  --rundir <eval-workspace>/iteration-1/ACV-OMIT-1/run-1
```

## Runs

- k=3 runs per case for acceptance benchmarks.
- Pass bar: at least 2 of 3 runs pass, for both cases.
- Live runs happen only with explicit human approval. `pnpm check` runs zero live
  LLM calls: it verifies only that the cases load, `seed_tree` builds clean repos,
  every graded `path:line` cite resolves inside its snapshot, and the grader works.
