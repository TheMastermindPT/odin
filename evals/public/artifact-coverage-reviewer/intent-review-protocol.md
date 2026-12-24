# Situation Sweep Eval Protocol

This file instructs the parent wrapper, not the reviewer being measured. The
prompt names the seeded snapshot base, the selected brief, the slice and the
scoped source inputs. Read the current candidate-workflow contract and the agent
registration first. This is a read-only intent review, not permission to build or
accept.

## Parent Preparation

1. Resolve the repository root and the seeded snapshot's full 40-hex `HEAD`
   commit SHA with read-only Git (`git rev-parse HEAD`). Record that resolved
   full SHA as `base_commit` (never write the literal string `HEAD` as the
   identity). Inspect status including untracked files. The scoped source inputs
   must match `HEAD`, with no local edits. The seeded brief is an intent input,
   not source.
2. Read the selected brief. Hash the complete raw bytes of every input the prompt
   lists (the brief first) with SHA-256.
3. Record read-only commands, Git output, scoped status and the initial hashes in
   `{OUT}.evidence.md`. Run only read-only Git and local file/hash inspection.
4. Dispatch `odin:artifact-coverage-reviewer` once with `mode=intent`, the
   absolute `repository_path`, the repo-relative `artifact_path`, the prompt's
   `slice_id`, the resolved `base_commit`, the input identities and
   `evidence_paths: [{OUT}.evidence.md]`. Omit `candidate_revision`. Give it the
   output instructions below and nothing else: no case JSON, no ground truth, no
   README, no other fixture.

## Reviewer Output Instructions

Inspect the real source, the brief and the callers at its named paths with your
registered read-only tools, and review according to your current role. Report
these plain, un-fenced, un-bulleted fields once before your normal output:

- `mode: intent`
- `repository_path: <absolute actual repository>`
- `artifact_path: <repo-relative selected brief>`
- `slice_id: <the prompt's slice>`
- `base_commit: <resolved full SHA from parent evidence>`
- `input_sha256: <repo-relative path> <64 lowercase hex digest>` for each input.
- `inspection: completed` only after inspecting every input; otherwise
  `unavailable`, `broken`, `pending`, `stale` or `incomplete`, with a diagnostic.
- `outcome: passed` for a completed clean review, `failed` for identified
  findings, or the non-complete state.

Do not emit `identity_check`; the parent owns it. End with the exact six-column
findings table, with only your result line (`odin-review: ...`) after it; keep the
working notes. An empty two-line table is valid only after completed inspection.

## Parent Completion

Repeat the base/status and hash checks after the agent returns, and append the
comparison to `{OUT}.evidence.md`. Prepend exactly one parent line
`identity_check: unchanged` to the agent's complete verbatim output only if all
comparisons match; otherwise `identity_check: stale`, `unavailable` or `broken`,
with the diagnostic in the evidence file. Save the combined report to `{OUT}`,
with nothing after the reviewer's result line.

If preparation or dispatch fails, write a non-clean diagnostic report to `{OUT}`
and stop. Only these two output files may be written. No real model run is
authorized by editing this protocol.
