---
name: implement
description: Execute approved slices, prove each behavior, review by lane, and stop for human acceptance per slice in the normal lane or once for the combined result in fast.
argument-hint: "[brief-design-slice-or-plan-path] [optional phase or slice]"
allowed-tools: Read, Edit, Write, Bash(*), Glob, Grep, Agent, ask_user_question, mcp__codescene__code_health_review
---

# Implement

## Read First

READ `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` before execution or resume. It owns the agreed brief and test contract, lane workspace setup and dirty-state preservation, candidate and contract identity, reviewer dispatch, and acceptance/integration gates. Follow that loop directly; a missing or broken shared workflow blocks execution.

Another skill may start this skill as its next step (its `**Next step:**` line); this skill still agrees the brief, workspace, and build authorization with the developer before any source edit. Skills that supervise a candidate themselves use the shared loop directly.

## Input and Scope

`$ARGUMENTS` accepts an approved short brief, design, slice, or plan, with an optional phase or slice selector; for a feature (shared **Intent And Brief**), its `intent.md` or a slice file, and the work runs from the slice file. A full plan and a prior chained design are not prerequisites. Ask for the intended input when it is absent or ambiguous; agree and record its short behavioral contract through the shared workflow before source edits.

With no artifact path in `$ARGUMENTS`, resolve one through `odin status --resolve` (shared **Intent And Brief**).

A fast-lane research artifact (its `lane: fast`) arrives without a design. In the fast lane, write the feature's `intent.md` and its slice file (behaviors and their examples) under `.odin/artifacts/features/<slug>/` with `lane: fast` and the research as `parent`. In the fast lane, ask the developer to approve the behaviors, confirm the fast lane (state in one sentence what the change touches) and authorize the build in one question; on approval, record both files, each its own call: `odin approve record <intent.md>` and `odin approve record <slice file> --slice <slice-id>`. That one question also covers creating the branch (name and starting commit); the approval hook still confirms the command itself. The rule that the human approves behavior before production code still holds.

A deep-review artifact (`.odin/artifacts/reviews/`) is a fix round on the reviewed branch. Its contract is the review's verified 🔴 and 🟡 findings (🔵 and 💭 only when the developer picks them); agree that list with the developer in one question before any edit. Before the build, write the round's contract into the owning design, inside the `## Developer Context` entry that records that agreement, as `#### Test Contract: fix<N>` (`fix1` for the branch's first fix round, then `fix2`): one behavior per behavior-changing fix, naming its finding ID, in the same grammar as a slice's contract, and a TDD-exempt item for a fix that changes no behavior. Lines added inside `## Developer Context` keep the design's approval. The fix round's slice ID is `fix<N>`: the slice preflight runs on the fix commit with `--artifact <design> --slice fix<N>`, like any slice. For a feature, the owning design is the last slice file of the reviewed range, and the preflight is `odin preflight --slice-file <that slice file> --slice fix<N>`. Each behavior-changing fix starts with its own expected red, then green. The round ends as one fix commit per round on the branch: it never amends a slice commit, and its message carries the trailer `Review: <review-path>` (the repo-relative `.odin/artifacts/reviews/<name>.md`), the one marker of a fix commit; a slice commit never carries it. The `Review:` line goes in the message's last paragraph, in the same block as any `Co-Authored-By:` line: git reads trailers only from that paragraph, so a `Review:` line in an earlier paragraph marks nothing. The next step runs deep-review again on the branch; deep-review allows 1 fix round before the developer decides. A deep-review artifact has no approved copy: the developer's one-question agreement on the findings list, recorded in the owning design's `## Developer Context`, is its approval; the approved-copy start check applies to the owning design, not to the review. In the normal lane, a fix commit voids the slice's acceptance: ask the human to accept the fixed revision again before validate.

A named phase limits the work; it does not waive the one-slice loop if it contains several slices. With no selector, agree the next pending real slice. Later detail stays under `Deferred Work` until its turn. Never interpret an omitted selector as authorization to execute the whole backlog.

Read the input, its referenced normative sections, relevant project guidance, and the current source. Historical implementation fences in shipped plans are historical proposals, not code truth. Resolve disagreements against approved intent and observed behavior; route changed intent or contracts through revise, not through silent implementation changes.

## 1. Verify and Prepare

On start and resume, verify managed Odin artifacts' recorded `content_hash` (for a feature slice, its slice file and `intent.md`) with `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <absolute-artifact-path> --root <repository-path>` without `--stamp`. Verify referenced plain documents by their hash and run the shared append-only check against the approved copy, without requiring artifact frontmatter on every referenced document. A failed check, a missing approved copy, or a mismatch needs reconciliation and renewed approval, not a silent re-stamp.

Reconcile the actual candidate, accepted predecessor, reviews, and evidence before selecting work. Existing checkmarks are claims to verify, not proof. Preserve the artifact status vocabulary `in-progress`, `in-review`, `ready`; document readiness is separate from slice acceptance and scope completion.

Use the shared workspace setup for the workspace the lane requires (shared **Lanes**), preserving unrelated dirty work. Record the original integration target separately from the accepted predecessor base. If setup or identity cannot be verified, stop before changing implementation files.

Completion criterion: one approved contract, one identified active slice with its lane, and a verified workspace for that lane. Missing behavioral proof requirements are a contract gap, not an implied TDD exemption.

## 2. Prove Each Behavior

For a slice file, before the first edit, build your own packet with `odin packet --mode build --slice-file <slice file>` (add `--slice fix<N>` in a fix round) and read its write-set, the rules and standing decisions that apply, the local checks and the known impact (its sections 4 and 5) before editing. Change only files its write-set allows. A broken packet (exit 2) stops here.

Write and edit source and test files with `Write` and `Edit` (never shell heredocs: some shells strip backslashes and corrupt escapes).

Follow the shared test contract one behavior at a time. Before a behavior's first test run, write its expected red reason in the TDD evidence (the contract's **Expected red**, when it states one); the observed failure must match it before the behavior's implementation is edited. Title the test with the behavior ID (`B1: …`; a Python test is a function titled `test_<id>_<what>`, such as `test_b1_rejects_empty_item`) and assert the approved example; compile/import errors and unrelated failures do not qualify, except an `ImportError`/`AttributeError` that names the new symbol the slice adds. A Python slice states its expected red as a pytest outcome: an `AssertionError`, or an `ImportError`/`AttributeError` that names the new symbol, never xfail. A Vitest or Playwright slice may state its expected red as a missing module the slice adds: a spec that cannot load only because it imports a file the slice adds (`Cannot find module '../src/cart'`, with `src/cart.ts` new in the slice) is an import red, which `odin reprove-red` reads as `failed-import`; a missing package, a syntax error, an unresolved alias (`@/cart`) or a module that already exists at the base never qualifies, and a missing named export from an existing file is an ordinary failing test (`… is not a function`). A raises behavior may also red as `Failed: DID NOT RAISE <X>`, only when `<X>` is the exception the test expects (`with pytest.raises(FixtureError)` first fails as `Failed: DID NOT RAISE FixtureError`). A behavior that maps one exception to another may red with the input exception escaping unmapped, only when the expected red reason named that type before the first run and it differs from the target exception ("a missing file becomes `FixtureError`" first fails with the named `FileNotFoundError` escaping). An escaping exception the reason did not name, a `DID NOT RAISE` for another exception, or a generic setup crash (a `TypeError` from a typo, a `NameError`) never qualifies. If the expected failure cannot be demonstrated, stop and resolve the contract mismatch with the human.

Write the minimal implementation, run the focused test, and record green. Complete this red -> green pair before starting the next behavior. The slice ends as exactly one commit (shared **Lanes**); intermediate red and green states are logged, not committed. To commit on main without prompts in this clone, only the developer can approve main once via `git config --local branch.main.odinApproved true` (either in their shell or by answering the hook's prompt when they ask you to set it; never set it unasked). A documented non-behavioral exemption must satisfy the shared contract and actual project rules; existing implementation is not itself an exemption.

Keep detailed evidence in a separate append-only record linked from `## TDD Evidence (implement)` in the owning artifact (for a feature, the slice file). Identify the slice, contract identity, behavior, test name/path, commands, observed failure and success, and evidence paths. Existing inline evidence stays historical; never rewrite or duplicate it. Record exemptions and their approved reasons. Preserve the chronological link from red through implementation to green; never fabricate historical red.

Completion criterion: every in-scope behavior has its own observed expected red followed by green, or a valid recorded exemption. Green is the entry to review, not acceptance.

## 3. Separate Independent Review/Refactor Gate

After minimal green, enter the separate independent review/refactor gate in the shared workflow, in this order:

1. Run the repository's deterministic checks and the slice preflight (shared **Lanes**: `odin preflight` for a slice file). A `changes-required` or `broken` preflight, or a failing check, stops here: fix it before any reviewer (no fix round is spent), or stop blocked. When `data.earlier_proofs` reports a `lost` earlier test, restore it or route to `/odin:revise`; when it reports an unacknowledged `touched` test, record `- Touches <slice-id>: <file> :: <test> — <reason>` (omit `:: <test>` for a whole-file test) in `## TDD Evidence (implement)` or an evidence file, run its `rerun` command (`rerun-earlier:` in CLI output) green, and rerun preflight.
2. Build the exact review input with `mode=candidate`: for a slice file, `odin packet --mode candidate` (shared **Candidate Identity**); use its candidate revision and contract identity rules, not a branch label or an ad hoc tracked diff.
3. Dispatch the reviewers the lane requires (shared **Lanes**) through `Agent` using the shared dispatch contract. Reviewers are read-only; your own inspection does not substitute for their review. When `.odin/config.json` sets `review.cross` (or the developer asks for a second model), also offer the opt-in cross-model review in the shared dispatch contract (asking the developer before any external send) using `odin packet --mode candidate --for-cross` (pre-send gated; exits `2` with `{ file, line, rule_id }` only and writes nothing on any hit).

Apply project-defined gates and the shared **Available Quality Checks** for test-quality lint, CodeScene, and mutation. Mutation runs once, on the final candidate after the last review round's fixes or after the developer ends reviews; a run on an earlier candidate never counts for a later one. Discover actual commands, scope, thresholds, and tool guidance; preserve availability-based checks unless an explicit permitted exception is recorded. Record absent tools as `unavailable` and failed invocations as `broken` with diagnostics. A required gate stays blocking in either case; never silently waive it.

Address verified findings in small changes. Re-run the affected tests and independent reviews after any edit; any new behavior starts its own expected-red cycle. Re-freeze the revision and discard stale approval claims, while keeping their old evidence. If dispatch or a required review fails, stop rather than self-approve.

Completion criterion: the frozen current revision has passing required checks and fresh independent reviews with no unresolved blockers.

## 4. Human Checkpoint

Present the exact candidate revision, contract identity, changed scope, red/green evidence, review findings, gate outcomes, and remaining work. In the normal lane, ask the human to accept this revision, request changes, or pause; in fast, keep this report for the combined acceptance. Passing tests and reviewer approval do not supply human acceptance.

In the normal lane, stop until the human accepts the exact candidate revision. Edits after that checkpoint invalidate acceptance for the changed revision and require new tests, reviews, and acceptance. Only then may an authorized next slice start from this accepted predecessor via the shared setup. In fast, a slice whose gates pass becomes the predecessor for the next authorized slice without a stop, and the human accepts the combined result once before integration. Every lane still stops at the shared **Lanes** stops. A request for one slice ends here even when more work is pending.

Update only evidence-backed progress for this slice. Keep pending, deferred, and blocked scope visible; the active slice being done never marks the whole scope complete. When evidence or progress changes a document body, run `odin approve check <artifact>`: `keep` re-stamps it and asks nobody; `ask` means the change went beyond appends and needs renewed approval. Contract edits belong to revise and require renewed approval.

## 5. Integration and Close

Slice acceptance is not integration permission. Request separate integration authorization for the exact accepted candidates and original target before any merge or equivalent integration action. Follow the shared integration gate, then require final combined integrated-tree validation against all accepted contracts, not merely the last slice's green checks.

Report the artifact path, active slice and exact revision, evidence/review results, human acceptance, integration authorization and validation state, and remaining scope. If paused or blocked, name the missing evidence or decision. Offer revise for intent changes and a handoff for session pauses; neither passing checks nor a closing message authorizes commits, more slices, or integration.

**Next step:** `/odin:deep-review <candidate-branch-or-range> lane=<lane> design=<design-path>` — Deep-review and validate run once over the whole feature's range after its last authorized slice (normal: after that slice's human acceptance). Pass the slice's lane and its approved design (for a feature, its `intent.md`). Run `/clear` first, then this command, so the next stage starts in a fresh session; stop here instead if a developer decision or any other **Lanes** stop (a failed, broken, or missing gate) is pending.

**Write the handoff (a step, not part of the message):** before printing the closing message, unless a stop is pending, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/handoff.mjs" write --next "<the next-step command>" [--artifact <path>] [--slice <id>] [--lane <lane>] [--decision "<open decision>"]...`; after `/clear`, Claude Code shows it once.
