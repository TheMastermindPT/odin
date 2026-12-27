# Candidate Workflow

Read this before shaping, executing, reviewing, revising, or validating a slice.
This file owns the workflow contract; callers select steps, not weaker gates.
Repository guidance and tool permissions still apply. This is an agent protocol,
not an execution sandbox or a mechanically enforced approval service.

## The odin Command

Run it as bare `odin <command>` (the plugin's `bin/` is on the Bash tool's PATH;
`odin --help` lists the commands, `odin <command> --schema` prints one's output
schema). Each call prints one JSON envelope. Check its `contract` is `1`: any
other value, or output that is not one envelope, is broken. Exit 0 is ok, exit 1
is findings or a question to act on, and exit 2 or `status: "broken"` is a
broken gate, never a pass: keep its `diagnostics` and stop.
`odin reprove-red` re-proves a slice's red and takes a `data.reprove` line of
`odin preflight` unchanged; its `uncertain` verdict is never proof (validate
owns how each verdict is reported). `--repeat <n>` (1 to 5, placed before the
line) runs it n times, each in a fresh scratch copy; a test red in some runs
only is `flaky`, never proof either.
When a slice adds or updates a shared test-support helper that its new tests import (reported as `not overlaid`), pass `--support <path>` (repeatable, changed test-support files only) to overlay that helper explicitly and record it in `data.support_overlaid`. One inside `src` needs a `Test support:` line in the approved contract (`test-contract-authoring.md`).
A red proof has two halves, and `odin reprove-red` runs both: the test fails on the base,
and it passes on the slice commit, in a clean copy of it. A test that fails on the commit
is `changes-required`; one nobody can tell is `uncertain`, its `green_why` saying why and
how to go on (`odin-commands.md`, **Both Halves Of A Red Proof**).

Other `odin` commands, runner settings, `--get` and `NEXT:` live in `${CLAUDE_PLUGIN_ROOT}/skills/_shared/odin-commands.md`. Run `odin next`: exit 1 is a stop for the developer, never permission.

Wayfinder effort maps (`odin map`, `odin board`, `odin import-map`) and Living Guidance (`/odin:annotate`, `inline` and `shadow` modes) live in `${CLAUDE_PLUGIN_ROOT}/skills/_shared/maps-and-guidance.md`.

## Intent And Brief

Keep one short authoritative brief for the intended outcome, concrete scenarios,
non-goals, constraints, decisions, and verification obligations. A design is an
optional deeper explanation; a plan is an optional scheduling view. Neither is
a second source tree. Implementation bodies live only in repository files.
Use a short signature or consumer example only when it explains a decision.

Feature folder layout (`.odin/artifacts/features/<slug>/`) and flat briefs (`.odin/artifacts/designs/<name>.md`) live in `${CLAUDE_PLUGIN_ROOT}/skills/_shared/briefs-and-approvals.md`.

Give behaviors stable IDs. Read `test-contract-authoring.md` in this directory
before authoring their expectations and exact examples.
The human approves intended behavior before production implementation begins.
Expected outcomes come from that agreement, not from the candidate's output.

Contract identity, `odin approve record`, provenance, `odin approve check`, the append-only check (`append-only.mjs`), and per-slice candidate acceptance (`odin accept`) live in `${CLAUDE_PLUGIN_ROOT}/skills/_shared/briefs-and-approvals.md`.

Fully detail only the next executable slice. Keep later goals, dependencies,
risks, and the question that unlocks each under `## Deferred Work`, outside
executable Phase headings (in a feature, in `intent.md`; a later slice gets its
slice file when it is refined). Deferred does not mean completed or exempt.
Resolve cross-cutting interfaces and irreversible choices before work relying
on them; local implementation detail can be learned during the slice.

When a plan uses counters, `phase_count` counts executable `## Phase N` headings;
`unresolved_phase_count` counts those without a complete build-approved contract.
These counters do not measure implementation, review, acceptance, or deferred
scope. `ready` means the stated intent passed its document gates, not that every
future goal is executable. A next-slice approval never authorizes deferred work.

When `$ARGUMENTS` names no artifact path, a skill that points here runs `odin status --resolve`, with the slice token when one was given (`odin status --resolve s2`). When `data.resolved` names a feature, say in one line which feature and slice it picked, and use its `slice_file`, else its `intent`; /odin:pr always uses its `intent`, since a PR's design is the feature's `intent.md`. When `data.resolved` is null, show `data.why` and ask for the path; never pick one yourself. The command resolves only when exactly one feature names the current branch, in its `intent.md` or in a slice's `build_branch`, and no reconcile is pending, and a slice token must match exactly one slice file: an exact slice id, else `s<N>` or `<N>` for the `<NN>-` file prefix, never a partial match. It never chooses by file time.

## Workspace And Authority

Keep these three decisions separate and record their exact scope:

- **Build authorization:** permission to implement a specified contract in a
  named workspace, with bounded commands, effects, and continuation scope.
  Approving a slice contract gives it too, when that question said so and named
  the workspace (`briefs-and-approvals.md`, **Building On The Approval**). It never
  covers a commit, push, merge, integration or acceptance.
- **Candidate acceptance:** the human accepts the exact reviewed result: each
  slice in the normal lane, the combined result in fast (**Lanes**). Passing
  tests is not this decision.
- **Integration authorization:** explicit permission to integrate a specified
  accepted candidate into a named target. Candidate acceptance alone grants none.

Planning-only requests stay document-only: running `design` or `plan` is no
permission to write application code. Ask when build authority is missing.

For candidate work, use the workspace the slice's lane requires (**Lanes**).
Before creating a branch or worktree, inspect repository root, current branch, status including untracked
files, existing worktrees, and the intended integration target. Agree the new
path, branch, and exact starting commit. Verify its parent directory exists and
the destination is unused. A user may explicitly select another workspace;
record that choice and retain the same ownership and review rules.

Uncommitted work is not part of a new worktree's starting commit. Never silently
stash, copy, discard, reset, or commit another person's changes to make setup
work. If the slice requires them, ask for an explicit transfer or checkpoint
decision. Otherwise leave them untouched. Protect unrelated untracked files too.

A worktree is **not a command sandbox**. Git shares repository metadata and refs;
commands retain host filesystem, credential, network, and database access.
Use isolated test data, appropriate ports, and explicitly permitted effects.
Do not run destructive migrations, deploy, or access real services merely because
the code is isolated.
Commit, push, merge, cherry-pick, and cleanup only when explicitly authorized.

Ask via `ask_user_question` before creating a branch or worktree (unless a
recorded build authorization names it) or making a GitHub write, showing what will be created or sent. The approval hook then
shows a second confirmation for the command itself; that one is enforced, so
never try to avoid it (any bypass would make the hook trust the agent).

## Lanes

Every slice runs in one lane: `fast` or `normal`. An older artifact's
`rigorous` reads as `normal`. `lane.mjs` judges only size and the file kinds a
path names for certain (migrations, CI, containers, env files, manifests, schema
and API-surface files, graph hubs), never words in file names. A slice is fast only when `lane.mjs` says so
and the developer confirms it: state in one sentence what the change touches,
in the same question that approves the fast slice.
A feature's lane
lives in the frontmatter of its discover, research and design artifacts as
`lane:` with `lane_reasons:` (the classifier's reasons as one inline list);
discover estimates it, research confirms it with `lane.mjs --paths`, design
carries it, and each step only raises it. The active-slice brief records a
`Lane:` line when the brief is written: the higher of the feature lane and
`lane.mjs --paths` over the slice's planned files, so a slice never runs below
its feature. Before candidate review, `lane.mjs --range <base>..<candidate>`
re-checks it on the real diff; a re-check only raises the lane. Run the helper
as `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/lane.mjs"`. A missing `Lane:`
line, a missing feature lane, or a broken lane call means `normal`, never
`fast`; a broken call never lowers a recorded lane, and its `lane: broken:`
diagnostic is kept.
A raise is recorded as an appended `## Developer Context` entry (the approved
`Lane:` line stays); the remaining steps follow the raised lane, and steps the
raised lane needed earlier (a linked worktree, intent review) are re-run or
recorded as residual risk by the developer's decision.

Wherever odin says accepted predecessor, fast means the gate-passed
predecessor; the normal lane means the human-accepted one.

| Step | fast | normal |
| --- | --- | --- |
| Workspace | branch in the main working tree | linked worktree |
| Intent review | no | yes |
| slice-verifier | yes | yes |
| Code/coverage reviewer pair | no | yes |
| Per-slice human acceptance | no | yes |
| Deep-review depth | light | full |
| Approach check | no | yes |
| Mechanism options | no | yes |

A fast slice falls back to a linked worktree when the main working tree has
uncommitted changes unrelated to the slice; never stash, move, or commit them.
Run the deterministic checks (tests, types, lint, and CodeScene where available)
before dispatching any candidate-mode review agent. These are the repository's
normal checks, not its deepest pre-push gate; that one runs once, on the final
candidate.
CodeScene among them is advisory (**Available Quality Checks**): a score below
its target never stops review on its own.

Slice preflight invocations (`odin preflight`, `data.earlier_proofs`, flat briefs, and `fix<N>` rounds) live in `${CLAUDE_PLUGIN_ROOT}/skills/_shared/review-and-integration.md`.
Findings (exit 1, `changes-required`) are fixed before any reviewer runs (no fix
round is spent), and exit 2 is a broken gate that blocks (`broken`): both stop
before any reviewer is dispatched. A frozen snapshot has no slice commit,
so record `preflight: not run (no slice commit)`, never a pass. Save its output
(the envelope, or the helper's lines) as `<slice-id>-preflight.log` in the
feature's evidence folder; that log joins `evidence_paths`, and its unchecked
tests go to the reviewers as tests nothing deterministic has checked.

A fix round is one review of the candidate followed by its fixes, in any lane.
Intent review gets at most 1 round, counted inside the 2-round cap: a slice
whose intent review needed fixes has one candidate round left before the stop.
That round includes its confirming rerun on the fixed brief, wherever the rerun
happens (design, plan or revise); if the rerun still finds a blocker, stop with
the cap choices below instead of starting another intent round.
Reopening the approach starts a new 2-round cap for the revised contract; the
earlier rounds stay in evidence.
A triage switch to another mechanism (`artifact-review-dispatch.md` section 4) is
owned by the skill that holds the contract: in an intent review, design or plan
reopens the affected commitment and reruns **Mechanism Options** itself (no approved
copy exists yet, so it is not a revise); in a candidate review, it is a revise of the
active slice and counts as reopening the approach, starting the new cap once. A
second switch on the same slice is not started: stop and ask the developer with the
cap choices below.
Splitting a slice is no new approach: each new slice inherits the rounds already
spent on the source (1 spent leaves 1; 2 spent hits the stop first).
The rules of the night, where told, replace these stops.
After 2 fix rounds, with a blocker still open or its fix read by no review, stop
and ask the developer with `ask_user_question`, presenting it and the choices: one more fix round, accept the
post-round fixes as residual risk, pause, or reopen the approach (route the
slice to revise with a drafted alternative, keeping all prior evidence); never
start a third round unasked.
Before asking, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/convergence.mjs"`
with one `--round <base>..<candidate>=<blockers>` per reviewed candidate (counted
as below). On
`convergence: reopen`, offer reopening the approach as the first choice, with one
alternative drafted from the blockers' mechanisms. A `convergence: broken:`
answer is reported with its diagnostic and never treated as `keep`. With a
single reviewed candidate (the intent round used the other), record
`convergence: not run (one candidate round)`: neither keep nor broken, and
still offer reopening.
The cap never turns unresolved findings or an incomplete inspection into
acceptance. At that stop the developer may accept fixes made after the last round
without a further review; record the unreviewed delta as residual risk.

When a completed review returns 0 blockers (0 pair `blocker` rows and 0 `slice-verifier` `VIOLATION` entries), that stage's reviews end: the agent settles the small points; its fixes start no new round; `artifact-review-dispatch.md` (**Zero-blocker round**) says when to ask and when one pass reads them.

The chain is implement → deep-review → validate: deep-review runs before validate,
at the depth the table names, so validate certifies the final code once.
Deep-review fixes are separate fix commits, one per fix round, that never amend
a slice commit. Deep-review has its own cap: after 1 fix round with the review
still blocked, stop and ask the developer with `ask_user_question`; a third
deep-review, even a targeted one, never starts unasked, nor one after fixes
picked from a clear review.

When commits are authorized, each slice ends as exactly one commit on the
feature branch. Without commit authority, the slice ends as one frozen snapshot
(**Candidate Identity**). Observe and log each red and green, but do not commit
intermediate states; an uncommitted red or green state is identified by its
parent commit plus a digest of its complete working-tree patch, untracked files
included, recorded in its log. Commit once the slice is green; review fixes
amend that commit while it is unpushed, which gives a new candidate identity
whose checks re-run, and its reviews after a blocker. Never amend a pushed commit: a fix after the
slice commit was pushed is a stop, and the developer decides whether a follow-up
commit is allowed. The commit message carries the red and green evidence summary.

In fast, a slice whose gates pass becomes the predecessor for the next slice
without a human stop, and the developer accepts the combined result once before
integration. In the normal lane, the human accepts each slice.
Every lane still stops for scope or contract changes, blockers left after the fix-round cap (2 for slice reviews, 1 for
deep-review), missing authority, and required gates that are missing, failed, broken,
unavailable, pending, or stale (**States And Evidence**).

## Candidate Identity

The review packet schema, `odin packet` (`build|intent|candidate`, `GLOSSARY.md`), and commit/snapshot capture rules live in `${CLAUDE_PLUGIN_ROOT}/skills/_shared/review-and-integration.md`.

Freeze writes while reviewers read. Compare the manifest/commit and contract
hashes before and after review and again before acceptance. A mismatch makes
the review stale, unless the candidate identity is unchanged and both the
reviewed and the current contract version pass the append-only check against
the same approved copy.
If a complete identity cannot be captured or reproduced,
block candidate review rather than report an approximate result as approved.

For a subsequent slice, its base is the exact accepted predecessor (as
**Lanes** defines it per lane). If that
predecessor is an uncommitted snapshot, record its digest in addition to the
underlying `base_commit`, retain the frozen contents, and supply the incremental
diff plus full candidate snapshot. A new worktree cannot inherit those edits by
branch name. Preserve the chain so final validation can inspect the whole change.

## Slice Loop

1. Read current source, applicable guidance, approved intent, and predecessor
   evidence. Select the next bounded slice. Resolve its open behavior questions
   and get Build authorization if not already explicitly recorded for this scope.
2. In the normal lane, run `slice-verifier` in `intent` mode against the
   proposed contract and real predecessors. It checks feasibility, commitments,
   dependencies, base guarantees, and atomicity, not implementation correctness.
   Stabilized briefs also receive the independent reviewer pair through
   `artifact-review-dispatch.md`, in `intent` mode; the coverage reviewer owns
   whether each example catches a wrong implementation and which
   situations the code at the seams can reach that no behavior covers, so an intent review
   that runs slice-verifier runs the pair too. Fast skips intent review (**Lanes**). Reuse a
   still-current intent review; do not repeat it just because the skill changed.
3. Write one failing behavior test through the agreed seam. Run the smallest
   relevant command and observe the contract's Expected red failure. Setup errors,
   unrelated compile failures, or retrospective claims are not red evidence. An
   import of what the slice adds is: in Python an `ImportError`/`AttributeError`
   that names the new symbol; in Vitest or Playwright a spec that cannot load only
   because the module it imports is a file the slice adds (`Cannot find module
   '../src/cart'`), which re-proof reads as `failed-import`. A missing package, a
   syntax error or an unresolved alias is never one.
   If minimal interface scaffolding is necessary, establish it without the behavior
   and rerun until the behavioral failure is observed. Write the smallest real
   implementation to get green, then repeat for the next behavior.
4. Enter a **separate independent review/refactor gate** after green. Capture
   the candidate identity. Run the deterministic checks and the preflight
   (**Lanes**) first; a `changes-required` or `broken` preflight stops here.
   Then build the review packet (**Candidate Identity**) and dispatch
   `slice-verifier` in `candidate` mode in every lane, and the independent code
   and coverage reviewers in `candidate` mode in the normal lane, against actual
   source, tests, and evidence. Keep reviewers read-only. Triage findings per the shared dispatch.
   Refactor only in this separate gate; rerun checks and obtain fresh candidate
   reviews after any source, test, contract, or relevant configuration change;
   up to the **Lanes** cap; no new round for a **Zero-blocker round** fix or a
   contract change the append-only check keeps.
   Refactor in small behavior-preserving steps and rerun the relevant tests
   after each; revert a step that breaks them.
5. Run the slice's required automated and manual verification, preserving exact
   command, working directory, result, and inspected revision. Missing manual
   proof remains pending. Apply the availability-based checks below as well as
   repository policy and the approved verification scope; discover actual commands
   rather than inventing them from a script name. Add deep review where required.
6. Present the behavior now demonstrated, differences from agreed expectations,
   remaining uncertainty, findings/resolutions, and exact candidate identity.
   In the normal lane, ask the question of `odin accept --check` on this
   candidate; in fast, keep this report for the combined acceptance
   (**Lanes**). A discard choice is not blanket permission for destructive
   cleanup; preserve other work.
7. After acceptance (normal) or passing gates (fast), make this exact
   candidate the next predecessor. Continue
   only within recorded build authority. Detail the next slice just in time; in
   the normal lane, run **Mechanism Options** (`dimension-sweep-and-checkpoint.md`)
   on it when its trigger fires, before its contract is agreed;
   scope/behavior/permissions or major decision changes need renewed approval.
   Stop on deferred blockers instead of filling them with guesses.

Behavior-changing work requires observed red-green proof. Exemptions apply only
to genuinely non-behavioral changes with reasons, or a separately approved
exception permitted by repository policy. Difficulty writing a test is not an
exemption; rules of the repository being changed take precedence.

### Available Quality Checks

Retain Odin's availability-based checks unless an explicit exception is agreed
and permitted by repository policy. Run available test-quality lint on changed
tests. Use connected CodeScene for changed-file baseline and post-change review;
retain the existing advisory target of at least 9.0 with no new smells unless
project policy or a recorded accepted regression says otherwise; that target
is advisory and does not block on its own. Discover and
run an applicable mutation command for behavior-changing work when available;
verify its actual scope and arguments, not merely its script name. Wholly
non-behavioral work needs no mutation run. Mutation runs once, on the final
candidate after the last review round's fixes or after the developer ends
reviews; a run on an earlier candidate never counts for a later one. In validate, these are read-only
checks: findings go back to implement, never to an automatic source/test edit.
Absent tools remain unavailable; broken invocations retain diagnostics and block
their required check. An optional unavailable tool is not a successful check.

## Integration

Composed-candidate validation, target-SHA checks, and post-integration verification rules live in `${CLAUDE_PLUGIN_ROOT}/skills/_shared/review-and-integration.md`.

## States And Evidence

Keep document readiness, build authority, technical validation, human acceptance,
and integration state separate. A checkmark or `status: ready` grants no authority.

- `passed`: the named check ran on the identified input and passed.
- `failed`: a check ran and identified a defect or unmet criterion.
- `unavailable`: a required capability is absent; state which one.
- `broken`: a crash, timeout, malformed response, or corrupt evidence prevented
  a trustworthy result. Preserve the diagnostic instead of calling it unavailable.
- `pending`: not yet performed. `stale`: its bound inputs changed.

Missing, broken, failed, pending, or stale required gates block readiness or
acceptance at the corresponding boundary. Never convert them into an empty clean
review. Optional absent tools may remain unavailable without blocking; explain
their limited coverage. A waived finding cannot waive a mandatory authority or
proof requirement. Triaged concerns retain their rationale and residual risk.

Record inspection completion separately from finding disposition. A completed
inspection with findings is not a clean review. After explicit triage, its gate
can clear with accepted nonblocking concerns and recorded residual risk, provided
no mandatory blocker or proof gap remains. Preserve the original findings and
record clearance separately; do not relabel their historical outcome as clean.

Link evidence once from the brief; keep logs/source out of it. Record red then
green at their actual intermediate identities (for an uncommitted state, the
identity **Lanes** defines), and final verification at the
reviewed candidate. Beyond these, only the current candidate's preflight
log and deterministic-check result go to the reviewers; reruns while working are
not logged. Preserve prior results and decisions as history. Later fixes
produce new evidence and reviews; do not rewrite earlier failures into passes.
Validation reports facts and remediation needs without editing implementation.

## odin Problems

When a problem lies in odin itself (not the project), draft a local odin issue using the `odin-issue.mjs` command and trigger rules in `${CLAUDE_PLUGIN_ROOT}/skills/_shared/odin-commands.md`.
