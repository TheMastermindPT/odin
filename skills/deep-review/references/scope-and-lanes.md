<!-- Read by deep-review SKILL.md at Input and Step 1, at the pointer that names each section. Content moved verbatim from SKILL.md; apply as written, do not reword. -->

# Scope, lanes and signal mode

## Why scope resolution runs at Step 1.1

Scope resolution (default branch, range, ChangedFiles) is LLM-invoked at Step 1.1 via `${CLAUDE_PLUGIN_ROOT}/skills/deep-review/_helpers/review-range.mjs`; it depends on `$ARGUMENTS` and on conversational clarification, which render-time substitution cannot capture.

## Argument tokens (Input)

An optional trailing `lane=<lane>` token (`fast` or `normal`, an older `rigorous` read as `normal`; implement's next-step line passes it) is removed before scope resolution and sets the review depth at Step 1.6. An optional `signal=high` or `signal=normal` token, removed the same way, turns high-signal mode on or off at Step 1.7; with neither, the size of the change decides. An optional `design=<design-path>` token (the approved brief or design the reviewed slices implement, for a feature its `intent.md`, which holds the Decisions; implement passes it too) is removed the same way and is carried into the Step 8 next step. An optional `peers=on` token, removed the same way, turns on the Peer-Mirror agent, which is off by default: in measured use its peer findings did not survive verification (0 of 32). An optional `boundary=on` token, removed the same way, turns on the experimental boundary lens in high-signal mode (Step 3); it is off by default until the W4 Part 2 evals calibrate its ranking.

## Clarifying the scope (Step 1.1)

— options: (A) "review current branch vs default branch (first-parent)" → `auto`, (B) "review every tracked change vs HEAD (staged + unstaged)" → `modified`, (C) "review unstaged changes only" → `working`, (D) "restate scope" → free-text

## Helper output branches (Step 1.1)

If `strategy: unrecognised` appears, clarify using its `note:` and re-invoke. When it also prints `worktree: <path>`, the branch is checked out in another worktree: tell the user to run the review from a session opened in that path, and STOP — never fall back to an `A..B` range from this checkout, which widens the scope and makes every agent read this checkout's files. When it prints `warnings:`, show each warning to the user before continuing, record them under `## Reconciliation Notes`, and offer `auto` from the branch's own checkout when a warning names merge commits.

## Scope-spec translation table (Step 1.1)

   `<scope-spec>` translation table — map the user's substituted argument to one of these forms:

   | Argument shape | Pass to helper |
   |---|---|
   | empty (no argument provided) | `auto` |
   | literal `commit` / `staged` / `working` / `modified` | same word verbatim |
   | hex commit hash (4-40 chars, e.g. `abc1234`) | the hash verbatim |
   | `<A>..<B>` (e.g. `HEAD~5..HEAD`, `main..feature`) | the range verbatim |
   | comma- or whitespace-separated hashes (`h1,h2,h3` or `h1 h2 h3`) | the list verbatim |
   | branch name (must be checked out at HEAD in this checkout) | the branch name verbatim |
   | anything else (prose, mixed list, unresolvable ref) | clarify via `ask_user_question`, then re-invoke |

## Strategies (Step 1.2)

The mapping into the rest of the skill:

   - `strategy: first-parent` (`auto` / checked-out PR branch / commit list) — normal branches use `<range>` + `<fp_flag>`. Commit-list manifests also carry `commits`; those exact commits, including non-contiguous lists, are authoritative over the display range.
   - `strategy: explicit-range` (single hash / `A..B`) — use `<range>` without `<fp_flag>`. For `A..B`, `<base>` is A and A's own changes are not reviewed, as in git. For a single hash, `<base>` is the hash's parent so the commit itself is reviewed; when it is a root commit, the helper emits a root-inclusive revision instead.
   - `strategy: working-tree` (`commit` / `staged` / `working`) — no `<range>`; use the working-tree commands listed in the next bullet.

   `--first-parent` is orthogonal to `--no-merges`: the former prunes second-parent subtrees from reachability, the latter drops merge commits themselves from the log. Both flags are independently controllable in Step 1.

## Derived scope flags (Step 1.5)

   - `InScopeFiles` ← the `---in-scope-files---` block; the literal `(identical to changed-files)` marker means `InScopeFiles = ChangedFiles`. Used by the Step 6 pre-filter. `ChangedFiles` reflects *tree-reachability* (inflated on branches that back-merged the default branch); `InScopeFiles` reflects the *commits' own diffs* — what the developer actually authored (first-parent: union of the feature commits' `diff-tree` deltas; commit-list input iterates the user-named hashes to preserve non-contiguous-list intent; explicit-range / working-tree: identical by definition).
   - **Invariant**: `InScopeFiles ⊆ ChangedFiles`. On back-merged feature branches, `InScopeFiles ⊊ ChangedFiles` is the primary mechanism by which sidecar findings get dropped at Step 6.
   - `ManifestChanged` ← `manifest_changed:`; when `yes`, `manifest_files:` names the touched manifests/lockfiles (the Dependencies/CVE lenses' extraction source).
   - `LockstepSelfReview` ← `lockstep_self_review:`.
   - `PeerPairs` ← the `---peer-pairs---` block (`new_file \t peer_file \t heuristic`; heuristics: interface-impl pairs, the shared peer-noun suffix vocabulary, and stem similarity — only code pairs with code — source files outside the `.odin/` folder, never docs, config, migrations or evidence; tests are never peers, both-added pairs are excluded, capped per new file). `PeerStatus` ← `peer_pairs:` (the pair count, or `none — no code peers (<reason>)`). Empty block, or no `peers=on` token ⇒ skip the peer-mirror agent; an empty block keeps `PeerStatus` for the review's `## Pattern Analysis` line; without the token record `peer-mirror: off (default; peers=on runs it)` under `## Reconciliation Notes`. Co-modified peers are KEPT — the agent Reads them at HEAD (post-diff tree state), so any invariant present at HEAD counts as peer evidence regardless of whether the peer was edited in this diff.
   - `ReviewShards` / `ReviewPatches` ← the manifest's `shards` / `patches`; every reviewable file appears exactly once.
   - `PriorReview` ← `prior_review:`. `(none)` means no same-branch JSON baseline exists.
   - `HasGatingPredicate` = a shard patch adds or modifies a **status/enum-comparison predicate** (`Status == X`, `Status is X or Y`, `X.Contains(Status)`, pattern-match on a discriminator) OR introduces a new value into an enum referenced by existing gating predicates. NOT merely the presence of `if (!x) return`.
   - `ReviewType` = one of `commit | pr | staged | working`.

## Broken lane (Step 1.6)

A token that is not a lane is broken: read it as `normal` and record `broken passed lane: <value>`; keep a `lane: broken:` line from `lane.mjs` the same way. A missing or broken lane means `normal` (full depth), never `fast`.

## Light depth (Step 1.6)

   - **Light** — In the fast lane (light), dispatch no `integration-scanner`, no `precedent-locator`, no Security lens, no sink-candidate sweep and no Wave-3 agent. The review is Step 1, the deterministic pre-wave gates, one Quality `diff-analyst` per shard (it carries the documented-standards surface) and the Step 6 claim-verifier. Wave-1 lenses gated on input data (Dependencies, CVE, Peer-Mirror, Spec conformance) still run when their gate fires. Record each skipped part as `skipped (fast lane)`, never as `unavailable`.

## Signal mode rules (Step 1.7)

At light depth, the mode is always `normal` with reason `light depth`, because high-signal behavior runs only at full depth. At full depth, a passed token wins; with none, high-signal mode turns on when the reviewable file count is over `HIGH_SIGNAL_FILES` (80) or the net changed lines are over `HIGH_SIGNAL_LINES` (6000). `review-signal.mjs` owns both limits; they are uncalibrated until the W4 Part 2 evals. A `signal: broken:` line means `normal`: record it under `## Reconciliation Notes`. Record the mode and its `reason:` there too, and pass it as `signal` to the Step 7 store init, which writes `signal: high|normal` to the frontmatter and the summary line. High-signal mode changes Step 3 only (behavior-only quality rows, the hygiene pass, and with `boundary=on` the boundary lens), and only at full depth; normal mode runs every step as written. Step 4b's side-claim rule applies in both modes.
