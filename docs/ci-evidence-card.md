# CI Evidence Card (optional GitHub Actions step)

`odin evidence` builds a deterministic, machine-verified PR Evidence Card (zero human-written fields) from git, `odin preflight`, `odin reprove-red`, `odin scan`, `lane`, `seam-fit`, `odin surface`, `odin ratchet`, `odin migrations`, and matching Odin review stores. It runs **inside your existing CI job**, right after your dependency install and test steps, reusing your installed `node_modules` instead of spinning up a second environment or guessing your test command.

## Prerequisites

- **Node 24+** in the CI job (Odin runs TypeScript directly with zero runtime npm dependencies, so no `npm install` is needed inside `.odin-tool`).
- **Full git history** (`fetch-depth: 0` on your repo checkout) so `git merge-base` and per-slice history resolve accurately. A shallow depth-1 checkout leaves grafted parents and cannot compute `merge-base`.
- **`pull-requests: write`** permission on the job to upsert the PR comment. On fork PRs without write permission, or when `gh` is unavailable (HTTP 401, bad credentials, offline, or timed out), `odin evidence --post` falls back automatically to `$GITHUB_STEP_SUMMARY` with a diagnostic and never fails the job because posting failed.

## Add to an existing CI job

Add these two steps **after** your install and test steps (give your test step an `id: test` so `--checks-passed` reads its actual outcome):

```yaml
      # Once Odin is public (v0.2.0+), no token is needed.
      # While using a private checkout, pass `token: ${{ secrets.ODIN_READ_TOKEN }}`.
      - uses: actions/checkout@v7
        if: always() && github.event_name == 'pull_request'
        with:
          repository: TheMastermindPT/odin
          ref: v0.2.0 # pin to a release tag or full commit SHA
          path: .odin-tool

      - name: Odin Evidence Card
        if: always() && github.event_name == 'pull_request'
        env:
          GH_TOKEN: ${{ secrets.GITHUB_TOKEN }}
        run: |
          node .odin-tool/bin/odin evidence \
            --base "origin/${{ github.base_ref }}" \
            --head "${{ github.event.pull_request.head.sha }}" \
            --reprove \
            --checks-passed="${{ steps.test.outcome == 'success' }}" \
            --post
```

> Use `github.event.pull_request.head.sha` rather than `github.sha`: on `pull_request` events, `github.sha` points to GitHub's synthetic merge commit, which would mark reviews recorded at the PR head commit as `stale`.

## How it behaves

- **Upserts one comment:** `--post` searches paginated PR comments authored by the authenticated identity (`github-actions[bot]` in Actions, or the authenticated `gh` user locally) for `<!-- odin-evidence-card -->` and edits that comment in place instead of posting duplicates.
- **Informational by default:** `odin evidence` exits `0` when the card renders cleanly, even if a gate failed, is stale, or did not run. Pass `--fail-on failed` (fails on any `failed` or `broken` gate, including an open `disputed` cross-verify) or `--fail-on broken` (fails on `broken` gates only) to enforce it in CI.
- **Explicit gate states:** every gate reports one of `passed`, `failed`, `uncertain (<why>)`, `stale (<sha>)`, `not run (<why>)`, or `broken (<why>)`. The `reviews` gate counts only `deep-review`, `arch-review`, and `--role review` cross-model results (never `scout`, `verify`, or `sweep` outputs), honours the outer `odin cross` envelope (`status: "broken"`, `verdict: "uncertain"`, `verdict: "changes-required"`), scans both `.odin/artifacts/features/**/reviews/` and `.odin/evidence/**/reviews/`, and accepts absolute paths on `--review`. Slice contracts and preflights run against `--head` in a temporary detached worktree (never the working tree), and a malformed `.odin-lanes.json` makes the `lane` gate `broken`. The verdict line shows `✅` only when every gate passed, `⚠️` when none failed or broke but at least one is `not run`, `stale`, or `uncertain`, and `❌` when any gate is `failed` or `broken`.
- **Merge-base policy and the `policy` gate:** the `ratchets` and `migrations` gates read policy (`.odin/config.json` `ratchets` and `maturity`, plus `.odin/ratchets.json`) at the merge-base rather than letting a PR quietly relax its own rules, and `migrations` judges at the stricter of base and head `maturity` (so raising `standard` to `production` applies immediately, while lowering `production` to `standard` still judges at `production`). Whenever a range changes policy, a separate `policy` gate lists every change without masking gate outcomes: an unreasoned baseline raise or a deleted baseline entry for a configured ratchet is `failed`; a reasoned baseline raise, a removed or redefined ratchet (`pattern` or `paths` changed), or a lowered `maturity` (even with zero changed migrations) is `uncertain`; raising `maturity` alone is `passed` (informational). A newly added ratchet at head is still checked against head's baseline.
- **Migrations coverage:** `odin migrations` checks added, edited, deleted, and type-changed migrations in the range through git without running SQL or code. Editing or deleting an existing migration is a doubt (`uncertain`) at `production`. SQL migrations scan `DO` dollar-quoted (`$$` / `$tag$`) bodies as destructive SQL, flag DDL inside `CREATE FUNCTION` bodies as a doubt to check by hand, and respect nested block comments; JS/TS, Python, binary/UTF-16, and symlinked migrations are reported as `not checked` (never silently clean), while JS/TS files still check for an exported `down` rollback path. Below `production`, the gate passes while keeping the findings summary (`information only: ...`) in its detail column.
- **Public surface and `danger:` door:** `odin surface` diffs exported names of public and possibly public modules (including JS packages without an `exports` map, non-underscore Python submodules, and modules whose exposure changes through `package.json` or `__init__.py` without touching the module itself; non-code asset exports such as `.css` or `.json` are skipped). Removing a public name marks the card `one-way door`. If `odin surface` throws, a manifest is broken or an `exports` code entry point is missing, or a non-internal module's exports had to be guessed (unparseable JS/CommonJS export syntax, an unterminated block comment, a dynamic Python `__all__`, or a Python star import without a literal `__all__`), the card records the unseen surface and folds the verdict to `⚠️ uncertain`, showing `unknown door` unless another rule already made it `one-way door`.
- **When `.odin/` is gitignored:** `preflight`, `reprove-red`, and `reviews` report `not run (no tracked feature slices in checkout)` / `not run (no review store for this branch/range)` rather than `broken`, while `checks`, `scan`, `lane`, `danger:`, and `blast radius` still run and render.
- **Pre-post secret and personal-path gate:** before writing a PR comment or `$GITHUB_STEP_SUMMARY`, the rendered card passes Odin's pre-send gate. Any hit blocks both destinations, exits `2` (`broken`), and reports `{ file, line, rule_id }` only without echoing matched values.
- **Smallest-visual PR layout** inspired by Matt Pocock and Dex Horthy.
