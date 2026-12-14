# Reorganise an Existing Roadmap

Use this guide when turning an old roadmap document into `docs/maps/<effort>.md`, grouping flat items (such as a GitHub import) into phases, or re-sequencing an existing map.

## 1. Read the Repository Before Judging

Inspect real repository state read-only before trusting any status written in prose:

1. **Git history:** Run `git --no-optional-locks log --oneline -n 40` on the checked-out branch and default branch to see what actually landed.
2. **Branches and worktrees:** Run `git --no-optional-locks worktree list` and `git --no-optional-locks branch -a` to find active, unmerged, or stale work.
3. **Odin artifacts:** Run `odin status --all` and inspect `.odin/artifacts/` (features, intents, slices, validation reports, decisions).
4. **Linked issues:** If a map exists with linked `issue` numbers, inspect `.odin/maps/<effort>.snapshot.json` (or run `odin map sync <effort>` when GitHub is available; it reads GitHub and writes only that local snapshot file). When reorganising directly from GitHub issues, inspect their open and closed states read-only.

Every finding in your audit must cite its concrete source (commit, branch or worktree, artifact path, or issue number). Any source you cannot read or reach (for example missing `gh`, an unreadable worktree, or an inaccessible folder) must be listed explicitly as **`not checked`** with its reason, never reported as clean or absent.

## 2. Report Gaps and Drift (Read-Only)

Present a clear read-only report before proposing any edit:

- **Stale statuses:** Items or phases whose documented status disagrees with git history, branches, `.odin/artifacts/`, or linked issues.
- **Unmapped or phase-less work:** Real features or active branches missing from the roadmap, and open items that belong to no phase.
- **Out-of-order work:** Started or finished items whose declared prerequisites are still open.
- **Phases without a verifiable outcome:** Phases described only as internal layers or components with neither a user-visible outcome nor an explicit technical risk retired.
- **Blocking open decisions:** Unresolved product or architectural choices buried in prose that constrain multiple downstream phases.
- **Unchecked sources:** Every source listed as `not checked` and why.

Edit nothing during this step.

## 3. Challenge the Order Before Recommending

Before proposing a new map or order, run the full order check:

1. Name the single biggest remaining product or technical risk.
2. Name the **first phase where a person uses the product from start to finish** in real use (not isolated or mocked pieces).
3. List every unfinished phase before that first end-to-end phase and mark each one as **`must come first`** or **`can wait`**, with its concrete reason.
4. Offer **two or three concrete orders**, stating plainly what each order **gains** and what it **costs**. Include keeping the current order as one option.
5. Recommend one order and explain why. **Recommend keeping the current order when it is sound**; never propose changes just to look thorough.

Ask the developer via `ask_user_question` which order they choose. Agreeing on an order never permits code changes. Never invent dates or effort estimates; write `unknown` when nobody gave them.

## 4. Draft the Map and Preserve Past Decisions

Compile the proposed `docs/maps/<effort>.md` in `schema_version: 1` (keeping only today's valid keys: `id`, `title`, `kind`, `status`, `depends_on`, optional `ref`, `issue`, `owner`):

- **Phase encoding:** Each phase is an `epic` whose `depends_on` lists the required items that must finish before it can close. The first items of a later phase depend on the earlier `epic`. Optional items stay out of `depends_on` and are named in the map's prose.
- **Detail only the next phase:** Break only the next open phase into concrete items. Keep later phases lean (one prose heading per phase with its outcome, open decisions, optional items, and trigger to detail it).
- **Preserve decision rationale:** Add a `## Decision History` section in the map's prose carrying every past decision reason found in the old roadmap or linked notes. Explicitly flag any past choice whose reason is undocumented rather than inventing one.
- **Real refs only:** Include `ref` only for repository-relative paths that exist on disk.
- **Reconciling GitHub imports:** When reorganising flat GitHub-imported tasks into phases, preserve every existing `issue` number so later `odin map sync` calls stay linked.

## 5. Single-Question Cutover, Branch Warning, and Write

Status must live in only one place. Never leave two live status lists side by side.

1. **Plan the old-document edit (when migrating from a plain-text roadmap document):**
   - If the old document is **only a list of phases**, plan to replace its body with a short pointer to `docs/maps/<effort>.md` (with its past decisions kept in the map's prose).
   - If the old document **also holds rules, policy, or coordination reference** (for example lane policy, standing rules, or shared-surface rules), plan to replace **only** its status table and dependency drawing with the pointer to `docs/maps/<effort>.md`, leaving every rule and policy untouched.
2. **Check the branch:** Inspect the checked-out branch against the default branch (`git --no-optional-locks symbolic-ref --short HEAD` and `git --no-optional-locks symbolic-ref --short refs/remotes/origin/HEAD`; the second prints `origin/<name>`, so compare `<name>`). If on a branch other than the default branch, warn that the map change will live only on that branch; when the default branch is unknown or HEAD is detached (no branch checked out), say so and name the exact checkout or branch where the change lands.
3. **Ask once for the whole cutover:** Show the proposed `docs/maps/<effort>.md` and the exact edit to the old roadmap document (if any), then ask **one** `ask_user_question`: a **yes** writes both, a **no** writes neither. Edit nothing without a yes.
4. **Write and optionally record the ordering decision:** On approval, write `docs/maps/<effort>.md` (with the current UTC ISO timestamp in `updated`) and apply the agreed old-document edit. If the developer changed a major ordering decision worth logging, offer `odin decide --target docs/maps/<effort>.md --choice '<chosen order and why>' --rejected '<rejected order>' --owner human --source 'wayfinder reorg'`. Put each filled value in single quotes and write a single quote inside it as `'\''`, because double quotes let the shell run or drop text from the map.
5. Return to `SKILL.md` Section 2 (**Validate every edit**) to run `odin map check <effort>` and state explicitly that the change is not committed.
