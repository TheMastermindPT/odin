# Preflight, Candidate Identity, And Integration

Companion reference split verbatim from `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md`.

## Slice Preflight

Those checks include the slice preflight on a committed candidate, run from any
folder of the repository (it resolves the contract's paths from the root), with
`--base` the commit the slice started from, even when the slice spans several
commits. For a feature slice:
`odin preflight --slice-file <slice file> --base <base> --candidate <candidate> [--evidence <log>]...`;
its `verdict` is `acceptable`, `uncertain` (some Test lines could not be read:
`data.unchecked`), `changes-required` (exit 1, `data.findings`) or `broken`.
For a feature slice, `odin preflight` also checks whether this slice's diff
alters any test owned by an earlier approved slice (`data.earlier_proofs`): a
deleted, renamed-away, or skipped/commented-out earlier test (`state: "lost"`)
is `changes-required` and routes to `/odin:revise` (or restoring the test),
except when renamed to a new live test or retired by the approved contract below. A
modified earlier test (`state: "touched"`) is `changes-required` until you
record why in `## TDD Evidence (implement)` (or a passed `--evidence` file) as
`- Touches <slice-id>: <file> :: <test> -- <reason>` (omit `:: <test>` for a
whole-file test; for an intentional title rename, write
`- Touches <slice-id>: <file> :: <old-test> -> <new-test> -- <reason>` in
`## TDD Evidence (implement)`, since an `--evidence` file counts only for this
preflight and later slices do not see it; valid only when `<new-test>` exists,
is live at the candidate, is new (not already at the base), and stands for one
lost test only) and run its `rerun` command green. An intentional deletion or
removal of an earlier test is acknowledged only when the developer-approved
contract of this slice names `- Retires <slice-id>: <file> :: <test> -- <reason>`
(omit `:: <test>` for a whole-file test) outside append-only sections: a
retirement written only in TDD evidence, Developer Context, or a `fix<N>`
contract never qualifies (put it in the slice's approved contract through
`/odin:revise` and accept the slice again). Once acknowledged, a touched,
renamed, or retired earlier proof reads `uncertain` so reviewers and validate
can verify the green re-run or approved retirement.
A retirement counts only while its approval has the developer's answer on record:
with none, ask the developer, then run `odin approve record` again.
For a flat brief:
`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/slice-preflight.mjs" --artifact <brief> --slice <slice-id> --base <base> --candidate <candidate> [--evidence <log>]...`.
A deep-review fix round is checked the same way: its slice ID is `fix<N>` and its
contract is the `#### Test Contract: fix<N>` that implement writes into the owning
design's `## Developer Context` before the build, so `--artifact` is that design.
For a feature, the owning file is the feature's last slice file; that file then
holds two contracts, so pass `--slice fix<N>` to `odin preflight`.
For `data.earlier_proofs`, a slice is earlier when its file number is lower or when
a commit it was accepted at (`odin accept`) is `--base` or an ancestor of it, so a slice
inserted later with a lower number still has to keep the tests of the slices it is
built on. Either is enough. `data.diagnostics` names a lower slice that is not built
or accepted yet, a higher slice that is built but not accepted, and an accepted slice
whose commit `--base` does not hold: their tests are not guarded. An acceptance record that cannot be read makes the preflight `broken`.
On the slice's `build_branch`, a bare `odin preflight` works out the slice file,
base and candidate (`odin-commands.md`, **Worked-Out Arguments, --get And NEXT**);
an argument given always wins. When `odin preflight` matches tests by behaviour ID
alone, it names and leaves out tests unchanged since the base and lists undecidable
ones in `data.unchecked` (`odin-commands.md`, **Re-proof Links And Follow-Up Runs**).
A `contract line` entry in `data.unchecked` is a fault of the contract itself: a behavior
no test answers for (`test-contract-authoring.md`). In a `fix<N>` contract, repair the
text and run the preflight again. In an approved contract, leave the text and tell the
reviewers and the developer; only a changed contract, through `/odin:revise`, settles it.

## Candidate Identity

Each review receives the same packet, containing references rather than copied
source. Reuse this schema in `artifact-review-dispatch.md` and the three agents:

- `mode`: `intent` or `candidate`.
- `workflow_path`: parent-resolved absolute path to this shared workflow in the
  installed plugin. Supply it to every reviewer; an agent prompt does not
  establish its own filesystem location.
- `artifact_path`: authoritative brief/plan, resolved contract hashes, and the
  approved copy path.
- `slice_id`: stable slice ID, or the explicitly scoped brief for intent review.
- `repository_path`: the actual repository/worktree being inspected.
- `base_commit`: exact predecessor commit; retain the original integration
  target and starting SHA separately, not as a moving branch alias.
- `candidate_revision`: immutable commit plus clean candidate state, or a
  frozen snapshot as described below. Omit only in intent mode.
- `patch_path`: the parent's read-only Git evidence, a file holding the actual
  diff from `base_commit` to `candidate_revision` (for a frozen snapshot, its
  complete patch). Required in candidate mode: the one frozen view every reviewer
  shares, even though reviewers can also read Git through their read-only allowlist.
- `requirements`: the acceptance criteria, Behaviors and oracles in scope, as
  section references into `artifact_path` or the upstream FRD.
- `evidence_paths`: observed commands/results and previous acceptance records.
  Include the source revision to which each result belongs. Earlier review
  reports stay out of the packet: each review forms its own view.

For a feature slice, the packet is built, not hand-written (in candidate mode,
only after the deterministic checks and the preflight):
`odin packet --mode <intent|candidate> --slice-file <slice file> [--base <base_commit> --candidate <candidate_revision> --patch <patch_path>] [--evidence <path>]... [--out <path>]`
(the bracketed options but `--out` are candidate mode's). Its `data.rendered`, verbatim, is
the `review_packet`: the bindings above under the same names, the slice contract and
section 3, the intent excerpt with its "Left out" note (uncited decisions and dropped
headings); a large one goes as its `--out` file (`artifact-review-dispatch.md`, section
1). Use section 3 instead of reading `intent.md` whole: open `intent.md` only for a
decision or heading that note names and that you need, read only that part, and never
open its `Developer Context` before forming your own view. With `--for-cross` the note
names decisions by id only. Record
`data.packet_bytes` and `data.packet_sha256` with the review evidence. Never pass
an earlier review report as `--evidence`: the command refuses it as broken.
The command has three modes, `build|intent|candidate`: reviewers get `intent` or
`candidate`, and the builder reads `odin packet --mode build --slice-file <slice file>`
before its first edit (the write-set, rules, standing decisions, local checks and
known impact; no evidence yet).
An optional `GLOSSARY.md` at the repository root (the repository's own terms) is
shown in every mode's guardrails, capped at 200 lines or 16384 bytes with a
`glossary truncated` note; use its terms as defined. A `GLOSSARY.md` that is a link
to a missing file, a folder or unreadable makes the packet broken.
A flat brief keeps the field list above.

If commits are authorized, pin a commit SHA and verify candidate files match it.
Otherwise capture a frozen snapshot: base SHA, complete binary-capable patch,
and a sorted manifest of every included path with content digest, mode, symlink
target where relevant, and addition/deletion status. Include staged, unstaged,
and untracked candidate files; record and preserve deliberate exclusions.
Store new-file contents with the snapshot, not only their names. A tracked-only
`git diff`, branch name, or timestamp is not an identity. Never stage changes
just to obtain a snapshot without permission.

For a feature slice, `odin packet` left without its slice file (and in candidate
mode its base, candidate and patch) works them out from the branch as the preflight does,
and `--get data.rendered` prints the packet text alone.

The packet reaches the reviewers as a file in candidate mode, and inline or, when it is
large, as a file in intent mode. The parent checks a file's bytes and SHA-256 before and
after: `artifact-review-dispatch.md`, section 1.

## Integration

Validate the composed candidate against the entire approved scope, not just
the last slice. Check cross-slice interactions and whole-project gates. Report
remaining Deferred Work and manual checks separately from accepted slice count.

Before requesting Integration authorization, resolve the current target SHA,
compare it to the recorded starting target, and inspect the complete candidate
diff. If the target has changed, validate a separately prepared combined result
against that new target before presenting it. Preparing that result also requires
permission; never change the user's target worktree just to test a merge.
Rebases, conflict resolution, or changed dependencies require fresh affected
reviews and whole-result checks. Bind authorization to the accepted candidate,
current target SHA, integration method, and validated result identity.

Immediately before the authorized operation, recheck those identities. After
integration, verify the resulting tree matches the validated result and run the
required integration checks. A failed check means integration failed validation;
report it and request remediation, never silently reset or claim completion.
With no integration authorization, leave the accepted candidate isolated.

## When The Target Moved

The target holds commits that the validated commit does not, for example another
feature that merged first. The proofs were made without them, so nothing is integrated
yet. `target-base.mjs` tells: `/odin:pr` runs it. Before a merge made here without a
pull request, run
`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/target-base.mjs" --target <target> --local --validation <report-path>`.

A request for the pull request or the local merge also permits this one merge of the
target into the feature's own branch, so ask nothing. It permits no push.

1. On the feature branch, with nothing uncommitted, run the helper's `next:` command. Never rebase
   or amend: that voids the accepted slices. A merge keeps them.
2. On a conflict, keep what both features need, then `git add` and `git commit --no-edit`.
   Stop and ask the developer when the two contracts contradict each other.
3. Run `odin next`. After a clean merge it names `/odin:validate`; after a conflict one
   `/odin:deep-review` comes first, because nobody has read that code.
4. Validate the merge commit: the full suite and every project gate run again there. A
   result from before the merge does not count. A failure is fixed in a new commit on top.
5. Run `/odin:pr` again. Its question says that the target was merged and that sending
   accepts the combined result. For a local merge, ask that in the integration question.

A slice is judged and accepted at its own commit, never at the merge.

**Merging between slices.** Merging the target between slices is allowed only after a slice
is accepted and before the next one starts; inside an unaccepted slice, Odin stops with a
sentence. Merge; never rebase or amend an accepted slice. It is never required: do it when
the feature lives long, or when another feature changed files the next slices need. A clean
merge costs nothing: the next slice starts at the merge and accepted slices stay accepted.
After a conflict solved by hand, one full run of `suite.command` must pass at the merge or
above it; `odin next` prints the command. On red, repair it (amend while the merge is the
last commit, else a commit on top), or run again when the computer caused it; a suite
already red on the target is the developer's decision. If the merge changed or lost a
slice's own test file, `odin next` says so even after a green suite, and a person compares
it. Without `suite.command`, one line says that nothing checked the merge.

**How it ends.** At the end, when the target moves again meanwhile, go round once more.
After two merges at the end (merges between slices do not count), the helper names no
command: ask the developer. Either other merges into the target wait
until this feature is in, or the pull request opens behind it, with the missing commits
under Open decisions; then the check does not run again. Once the pull request is open,
a target that moves is for the repository's own checks.

With `state: unchecked` (offline, or no remote), tell the developer what was not checked
and never call the target unchanged. In a fork, the `upstream` remote is the target; pass
`--remote <name>` for another one. A stacked feature names the branch it stands on; when
that branch is gone after its merge, name the new target.
