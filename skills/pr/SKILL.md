---
name: pr
description: Open a feature's one pull request with its summary after validation passes — lane and why, slices with their evidence, review and validation outcomes, fix rounds, and cycle metrics — built by a helper and sent only after the developer approves the exact text. Use as the last odin stage after validate, or when the user asks to open the PR for a validated feature branch.
argument-hint: "[target-branch] [design=<design-path>] [validation=<report-path>] [review=<review-path>]..."
allowed-tools: Read, Write, Bash(*), Glob, Grep, ask_user_question
shell-timeout: 10
---

# PR

## Read First

READ `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` before starting, plus `${CLAUDE_PLUGIN_ROOT}/skills/_shared/odin-commands.md` (for `odin scan`) and `${CLAUDE_PLUGIN_ROOT}/skills/_shared/review-and-integration.md` (for **Integration**). The core owns the **Lanes** stops, integration consent, and the rule that every GitHub write is asked first. This skill writes no source, test or artifact; its only files are the evidence card and PR body under the git dir.

## Input

`$ARGUMENTS` names the target branch (the original integration target the feature started from), the approved design, the validation report, and any deep-review reports of the branch. Ask for anything missing or ambiguous; session history does not establish which report validates which branch. The branch is the one checked out where the skill runs.

With no artifact path in `$ARGUMENTS`, resolve one through `odin status --resolve` (shared **Intent And Brief**).

When the path came from `odin status --resolve`, pass `data.resolved.intent` as `design=`, never the `slice_file`: the PR summary reads the feature's lane from `intent.md`, and a slice file has none.

## 1. Check the Gate

Read the validation report. If there is no validation report for the branch, or its frontmatter `verdict` is not `pass`, stop: tell the developer which gate is missing or failed and offer no PR. This is a **Lanes** stop, never a warning.

If the report has no `candidate_revision` in its Review input line, stop and say the report names no validated commit: a broken report, not a mismatch. Otherwise resolve it with `git rev-parse --verify <candidate_revision>^0`; the commit the report validated (`candidate_revision`, resolved) must equal what `git rev-parse HEAD` prints, or only record commits may come after it; otherwise stop and name both commits, because the PR would carry code the report never validated. A record commit changes nothing outside `.odin/artifacts/`, `.odin/evidence/`, `.odin/decisions/log/` and `.odin/maps/`, changes no contract text (an existing `intent.md`, slice file or flat brief, its frontmatter, Developer Context and TDD Evidence aside), carries no `Review:` trailer, and is neither a merge nor empty. When the two commits differ, check that `git rev-list --count HEAD..<candidate_revision>` prints 0 (HEAD holds it), then read every commit that `git log --no-renames --name-status --format='%h %s, parents %p, review %(trailers:key=Review,valueonly,separator=%x2C)' <candidate_revision>..HEAD` lists, and the diff of each contract file it names. A commit you cannot tell is no record commit. Then, if `git status --porcelain` prints any path, stop and list the uncommitted paths, because they would not reach the PR — except untracked files (`??` lines) under `.odin/artifacts/`, such as validate's own report, which never block. These are **Lanes** stops: offer no PR.

Next, check that the target did not move: `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/target-base.mjs" --target <target> --validation <report-path>`. Exit 1: offer no PR; follow **When The Target Moved** (shared integration reference). Exit 2: report the detail and stop. Exit 0: its `base:` is `<target>` in the rest of steps 1 and 2; show its `unchecked:`, `note:` and `suite:` lines in step 3.

Then run the secrets and supply-chain gate from the repository root over what the PR adds. Because `--audit` contacts the network, ask one `ask_user_question` once per branch in this session before running `odin scan`: whether to include `--audit` (dependency vulnerability check via `osv-scanner` or the repo's package manager) or run offline only. Options: offline scan (default), scan with `--audit` (network). Remember the answer if this step reruns on the same branch.

Run the chosen command:

- Offline: `odin scan --range <target>...HEAD`
- With audit: `odin scan --range <target>...HEAD --audit`

The three dots compare against where the branch left the target, so only the branch's own added lines and dependency changes are checked (`--audit` checks the repository's current lockfiles). Read the envelope's `verdict`:

- `acceptable`: note any non-blocking (`moderate` or `low`) advisories in one line, then go on to step 2.
- `changes-required` or `broken`: stop, a **Lanes** stop. Show only `file`, `line` and `rule_id` for each unsuppressed blocking finding (plus `advisory` and `severity` for `vulnerable-dependency`) alongside its `data.fixes` entry, or the broken `summary`; keep flagged secret lines unopened and unquoted.
- `uncertain`: some file could not be checked (`unreadable` or `too-large`), or `data.audit.status` is `unknown` (missing auditor, offline, or timed out). Stop and ask one `ask_user_question` listing those unchecked `{file, rule_id}` rows and any `data.audit.reason`. Options: continue (the developer accepts the unchecked items), stop.

## 2. Build the Body

From the repository root, first build the machine-verified Evidence Card to the path `git rev-parse --git-path odin/evidence-card.md` prints (it lives under the git dir and is never committed):

`odin evidence --base <target> --head HEAD [--feature <slug>] [--review <review-path>]... --out <evidence-path>`

If `odin evidence` exits `2` (`status: "broken"`), report its summary and diagnostics and stop; never write an evidence card by hand.

Then build the factual PR body, embedding the card right under `## Summary` (smallest visual first):

`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/pr-summary.mjs" --base <target> --design <design-path> --validation <report-path> --evidence <evidence-path> [--review <review-path>]...`

The helper prints the whole factual body. Exit 2 with `pr-summary: broken: <detail>` is a broken input: report the detail and stop; never write a body by hand instead.

Replace only the two marker lines:

- `<!-- odin:agent summary -->` with two to four plain sentences on what the feature changes and why, taken from the design's intent.
- `<!-- odin:agent open-decisions -->` with a list of decisions still open for the developer (deferred unlocks, pending manual checks, accepted residual risk named in the design or the reports), or `none`.

Change no other line: every field inside `## Evidence` is machine-derived, and the lane, slices, reviews, validation, fix rounds and cycle metrics are the helpers'. Write the filled body to the path `git rev-parse --git-path odin/pr-body.md` prints; it lives under the git dir and is never committed. The title is the feature's topic from the design, in the repository's commit-subject style.

## 3. Ask Once, Then Send

First run the text check on the filled body and the title, from the repository, and again after every edit of either:

`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/pr-text.mjs" --body <body-path> --title "<title>"`

- Exit 0: go on.
- Exit 1: each line names a place and a rule, never the text: a folder of this computer (`personal-path`, `repository-path`), a private term, a leftover spike marker, or a secret (any other rule). Do not quote the text. Reword your own Summary, Open decisions or title. On any other line replace only the folder, term or secret with a placeholder such as `<path>`; this is the one change allowed there. When the line comes from a commit message, tell the developer that `git push` sends that message too, and let them decide before anything is sent. Then run the check again. When a line is meant, such as an example path, leave it and name its line and rule in the question below: only the developer's choice to send accepts it, for this exact text. A secret is never meant: stop, and say that it must be replaced where it is used.
- Exit 2 (`pr-text: broken: <detail>`): report the detail and stop.

Ask one `ask_user_question` that shows the exact body and the exact commands:

- `git push -u origin <branch>`
- `gh pr create --base <target> --head <branch> --title "<title>" --body-file <body-path>`

Options: send (run both commands), edit (change the summary or the open decisions, then run the text check and ask again), stop. On send, run the target check again (exit 1 or 2 stops as before, and nothing is sent) and the text check again (nothing is sent on exit 2, or on a finding the developer did not call meant), then the two commands in that order; the approval hook asks again for each, and for `gh pr create` it names the findings of the text check too, and that prompt is the enforced confirmation, so never try to avoid it. A failed push or `gh` call is reported with its output; never retry with other flags, another remote or a force push.

**Without `gh`.** Before asking, check that `gh` is installed: in `odin doctor`'s `data.tools`, the `gh` entry must have `present: true`. When it is absent, build the compare URL from the remote: `git remote get-url origin` gives `<owner>/<repo>` (from `https://github.com/<owner>/<repo>.git` or `git@github.com:<owner>/<repo>.git`). The URL is `https://github.com/<owner>/<repo>/compare/<target>...<branch>?expand=1`. Percent-encode `<target>` and `<branch>` first: every reserved character, such as `#`, `?`, `%`, `&`, `+` or a space, becomes its `%XX` form, and `/` stays as it is, so `fix/#123` becomes `fix/%23123`. The `...` and `?expand=1` stay outside the encoded names. Then ask the same question, but with only the `git push -u origin <branch>` command, the compare URL, the title and the body path. On send, run the push, then tell the developer to open the URL, paste the title, and paste the body from the body path. Never install `gh` and never call the GitHub API another way. When the remote is not on github.com, say so and give only the push command and the body path.

## 4. Close

Report the PR URL from `gh` (or, without `gh`, the compare URL the developer opens), the body path, and anything left open. Merging stays with the developer: this skill never merges, never approves the PR, and never deletes anything before the developer approves the exact commands (step 5). When the pull request has open human or external bot review threads, run `/odin:deep-review --pr <N>` to verify and triage them before making red-first fixes.

## 5. After the Merge

When the developer says the PR merged, or asks to clean up the feature, run from the main checkout (not the feature's own worktree):

`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/merge-cleanup.mjs" --branch <branch>`

The helper asks `gh` whether the branch's pull request merged and deletes nothing itself. Without `gh` it cannot tell, so it reports broken. Say that cleanup needs `gh`, and offer nothing.

- `merged: no (<why>)`: offer nothing; report the state.
- Exit 2 with `merge-cleanup: broken: <detail>`: report the detail and stop; a broken answer is never "not merged", and never a reason to delete anyway.
- `merged: yes` with a `blocked:` line: cleanup runs nothing while a `blocked:` line stands. Report it with its fix and offer to plan again once it is done: for the current-directory block, switch the checkout off the branch (or run from another checkout); for commits that are not in the pull request, push them to a new branch or pull request (a merged pull request's head does not move), or drop them if they are not wanted; for a head or remote tip that is not in the repository, fetch it with `git fetch <remote> <sha>`.
- `merged: yes` with no `blocked:` line: ask one `ask_user_question` that shows the plan's exact `command:` lines plus the archive of the branch's cycle-log lines. Before you ask, when the plan has an `odin preserve` line, run that line without `--remove` (it makes the copies and removes nothing) and `git -C <worktree> status --short --ignored`: a broken answer or a failed command is reported and stops the cleanup, and the question also lists every `data.skipped` file and every `!!` row outside `.odin/`, because none of them is copied and removing the worktree deletes them. Options: clean up (run them), stop. On clean up, run each `command:` line in order (the worktree line is `odin preserve --worktree <path> --remove`: it copies the worktree's evidence to the common git dir, reads the copies back, and only then removes the worktree; a broken answer is a failed command), then `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/cycles.mjs" --archive --branch <branch>`. Stop at the first command that fails: report it with its output and what already ran, and never archive after a failure; never retry with `--force` or another remote. The approval hook asks again for the branch delete and the remote delete; that prompt is the enforced confirmation, so never try to avoid it. A declined approval prompt is a stop: run nothing after it, the archive included, and report what already ran.
