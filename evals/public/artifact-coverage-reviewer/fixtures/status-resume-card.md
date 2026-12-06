---
date: 2026-11-26
author: lead-engineer
commit: 07930b9
branch: feat/w2b
repository: odin
topic: "odin status, a read-only resume card"
tags: [design, cli, status]
status: in-review
lane: normal
lane_reasons: ["new CLI command"]
last_updated: 2026-11-26
last_updated_by: lead-engineer
---

# odin status, a read-only resume card

## Intent

`odin status` prints a short resume card: where the work stands on this
repository and the one next step to take. It is a report (`judges: false`,
contract 1, `--schema`) and read-only: it writes nothing anywhere. Missing data is
never reported as 0 or empty: it says `unavailable: <reason>` or `none`, and the
two stay distinct.

Non-goals: the roadmap or map, git history ("recent momentum"), and anything
rendered. A later board composes those itself.

## Next Slice

`slice_id: s2`. Behaviors B1-B6. The data reuses the owning modules; `src/` adds
no new parsers.

Affected source/test paths (the seams the card reads):

- `src/contract.ts`, `src/cli.ts`, `src/doctor.ts`, `src/stats.ts`,
  `src/stats-log.ts` (the newest siblings; copy their style)
- `skills/_shared/approval.mjs` (`inspectApproval`, read-only; `checkApproval` and
  `recordApproval` may write sidecars and are never called)
- `skills/_shared/cycles.mjs`, `skills/_shared/cycle-timing.mjs` (structured readers)
- `skills/_shared/odin-issue.mjs` (pending drafts)
- `hooks/chain-handoff-retire.mjs` and the session-state hooks (any pending
  handoff or state marker)
- `scripts/dev/smoke-copied-plugin.mjs` (`REQUIRED_COMMANDS`)
- new: `src/status.ts`, `tests/odin-status.test.mjs`

## Test Contracts

### Test Contract: s2

- **Behavior B1**: Git: repo root, branch (or `(detached)`), dirty and untracked
  counts, HEAD short SHA and subject. Outside a git repo the result is `broken`,
  exit 2.
  - Example: a repo on `feat/cart` at `a8f5569 feat: cart skeleton`, one changed
    file -> `branch: feat/cart @ a8f5569 feat: cart skeleton`, `worktree: 1 changed,
    0 untracked`; the same call in a folder with no git -> `broken`, exit 2.
- **Behavior B2**: Active work. Features under `.odin/artifacts/features/<slug>/`:
  the status of `intent.md` and of each `slices/NN-id.md`, plus each one's
  read-only `inspectApproval` state. Active flat briefs under `.odin/artifacts/`
  (designs, plans and so on). A corrupt or unreadable sidecar or artifact is
  reported as such, never hidden. The current feature is chosen by a justified
  rule; the others are listed briefly.
  - Example: feature `cart` with slices `01-s1` (approved, matches), `02-s2`
    (approved, reopens) and `03-s3` (no approval) -> `slices: 01-s1 approved ·
    02-s2 changed since approval · 03-s3 not approved`.
- **Behavior B3**: Last activity: the latest stage and its timestamp on the
  current branch, from the cycle log. `unavailable` when there is no log; `none`
  when there is no record for this branch. Also show a pending chain-handoff or
  session-state marker, if one exists.
  - Example: a cycle log whose last record on `feat/cart` is `implement` at
    `2026-11-26T09:12:00.000Z` -> `last activity: implement at
    2026-11-26T09:12:00.000Z on feat/cart`; no log -> `last activity: unavailable:
    no cycle log`.
- **Behavior B4**: Pending issue drafts: a count, taken from the `odin-issue`
  module.
  - Example: two pending drafts -> `issue drafts: 2 pending`.
- **Behavior B5**: Next: one line naming the next action, derived only from
  observed state, with fixed precedence:
  1. a broken approval or sidecar -> reconcile it;
  2. a slice approved but changed since (`reopens`) -> re-approve or revise, never
     implement;
  3. a pending approval -> approve;
  4. an active slice -> `/odin:implement`;
  5. pending issue drafts -> `/odin:issue`;
  6. nothing -> start with `/odin:discover` or `/odin:diagnose`.

  If two states disagree, `next` names the reconcile step. It never invents
  progress.
  - Example: the B2 feature (`02-s2` reopens) -> `next: re-approve or revise
    .odin/artifacts/features/cart/slices/02-s2.md; do not implement it`; an empty
    repo -> `next: nothing in progress: start with /odin:discover`.
- **Behavior B6**: Writes nothing, and the result has the shape a later board
  reads: `data.lines` (a compact card of 6-12 lines), `data.next` as `{ action,
  reason, target }` with `action` one of `reconcile | re-approve | approve |
  implement | issue | start`, each feature as `{ slug, path, status, current,
  slices: [{ id, file, title, status, approval }] }` where `approval` is the
  `inspectApproval` state or `broken: <why>`, and ISO timestamps.
  - Example: on a repo with an active feature, the full file tree (sizes and
    mtimes, `.git` included) and the git state are the same before and after the
    call; `--schema` validates the envelope.

## Verification Notes

- Tests: an empty repo (no `.odin/`); an active feature with approved, changed
  and unapproved slices; a corrupt sidecar; a cycle log plus pending drafts;
  outside a git repo -> exit 2; `--schema` validates; writes nothing, on a repo
  with an active feature, not only on an empty one.
- `status` is required in the smoke script's `--help` check.
- A short mention in `skills/_shared/candidate-workflow.md` ("odin Command").

## Developer Context

- The read-only rule is why `inspectApproval` is the only approval call: the
  other two may write sidecars.
- Conflicting approval states route to reconcile rather than to any build step.
