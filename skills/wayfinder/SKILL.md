---
name: wayfinder
description: Create, update, check, sync, import, or publish a Wayfinder effort map in docs/maps/<effort>.md and render the deterministic odin board. Use when planning a multi-slice effort, checking worktree and slice drift against a roadmap map, syncing GitHub issue status offline, or opening the deterministic board.
argument-hint: "[effort-slug] [sync|publish|import|board]"
allowed-tools: Read, Write, Edit, Bash(*), Glob, Grep, ask_user_question
shell-timeout: 15
---

# Wayfinder

## Read First

READ `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` and `${CLAUDE_PLUGIN_ROOT}/skills/_shared/maps-and-guidance.md` before starting. `maps-and-guidance.md` defines `odin map`, `odin import-map`, and `odin board`; **Workspace And Authority** in `candidate-workflow.md` owns the rule that every GitHub write is asked first. This skill manages tracked effort maps under `docs/maps/<effort>.md` and reads live status and git state; it never edits application source code or fabricates approvals.

## 1. Choose the Mode

Inspect `$ARGUMENTS` and check what already exists under `docs/maps/` (read-only):

- **Create or update a local map** (default when naming an effort or starting a new one): go to Section 2.
- **Sync, import, or publish with GitHub** (`sync`, `import`, or `publish`): go to Section 3.
- **Render the board only** (`board`): go to Section 4.

If multiple maps exist under `docs/maps/` and `$ARGUMENTS` does not name one, list them and ask which effort to work on via `ask_user_question`. Never guess.

## 2. Create or Update a Local Map

### Creating a new map

Interview the developer briefly (one focused `ask_user_question` at a time) to settle:

1. The kebab-case effort slug (`docs/maps/<effort>.md`) and short title.
2. The epics, slices, and tasks in scope (`id`, `title`, `kind: epic|slice|task`, `status: todo|doing|review|blocked|done`, `depends_on`, optional `owner: human|lead|worker`, and optional `ref` paths to existing `.odin/artifacts/...` or `docs/...` files).

Write `docs/maps/<effort>.md` with brief human context outside the block and exactly one fenced ```` ```odin-map ```` JSON block (`schema_version: 1`, `effort` matching the filename, ISO `updated`, and `items`).

### Updating an existing map

1. Run `odin map check <effort>` and `odin board --map <effort> --text`.
2. Inspect any reported drift (such as a map item marked `doing`, `review`, or `done` whose linked slice is unapproved, or a `todo` item whose branch is already active) and any feature slices from `odin status --all` that are not yet on the map.
3. Never change map statuses silently. Show the observed drift and ask the developer via `ask_user_question` which status or item updates to apply.
4. Edit only the agreed fields in `docs/maps/<effort>.md`, keeping human prose outside the ```` ```odin-map ```` block intact, and update `updated` to the current UTC ISO timestamp.

### Validate every edit

After creating or updating a map, always run:

`odin map check <effort>`

- `acceptable` (exit 0): proceed to Section 4 (or report completion).
- `uncertain` (exit 0): surface every diagnostic (such as a `done` item depending on a non-`done` item) and ask whether to adjust the map or keep it as noted.
- `broken` (exit 2): fix every reported error (syntax, unknown key, cycle, duplicate id or issue, missing or escaping `ref`) and re-run `odin map check <effort>` until it clears.

## 3. Sync, Import, or Publish with GitHub

### Sync issue states (read-only)

Run:

`odin map sync <effort>`

This fetches current GitHub issue states for linked `issue` numbers and writes `.odin/maps/<effort>.snapshot.json`. Report the snapshot time and any diagnostics. If `gh` is missing or unauthenticated, report the exact diagnostic and stop; never fabricate issue states.

### Import a map from GitHub

Run (passing exactly one of `--milestone`, `--label`, or `--issues`):

`odin import-map --effort <slug> (--milestone <name> | --label <name> | --issues <n,n,...>) [--repo <owner/repo>] [--title "<text>"]`

- `acceptable` (exit 0): `docs/maps/<effort>.md` was created and validated.
- `uncertain` (exit 0, `data.path: null`): nothing was written (for example `gh` is unavailable or unauthenticated, or zero issues matched the filter). Report the exact diagnostic and stop; never treat this as a completed import or fabricate a map.
- `broken` (exit 2): `docs/maps/<effort>.md` already exists (never overwritten), more than 1000 issues matched, the pre-send gate tripped, or a named issue could not be fetched. If the target map already exists, stop and ask the developer how they want to reconcile instead of overwriting.

### Publish map items to GitHub (outward write)

1. First run a dry run (never passes `--apply`):
   `odin map publish <effort>`
   If it exits `2` (`broken`, including a pre-send secret or personal-path gate hit or a broken map), report the summary and `{ field, rule_id }` diagnostics (never echoing secret text) and stop.
2. Show the developer the exact list of issues that will be created or updated from the dry-run output, along with the exact command `odin map publish <effort> --apply`.
3. Ask one `ask_user_question` with explicit confirmation options (publish with `--apply`, keep local only). Never run `--apply` without an affirmative answer.
4. On approval, run `odin map publish <effort> --apply`. The outward-action approval hook also prompts for enforced confirmation; never try to bypass it. Created issue numbers are written back and re-checked before any existing issue titles are updated (stopping as `broken` with `no title updated:` if the re-check fails). If declined or if `gh` fails, stop and report the exact output (idempotency markers ensure a later retry will not duplicate created issues).
5. Re-run `odin map check <effort>` after issue numbers are written back.

## 4. Show the Board

Run one of:

- `odin board [--map <effort>]` to write `.odin/board.html` (add `--open` only if the developer asked to open it in a browser).
- `odin board [--map <effort>] --stdout` when rendering inline (for example with T3 `html_render`, passing `data.html` without modifying `.odin/board.html`).
- `odin board [--map <effort>] --text` for plain-text terminal output.

If `odin board` returns `mode: "map-list"` (multiple maps, no `--map`), show the list and ask which map to display. If it exits `2` (`broken`), report the diagnostics and stop; never render a hand-written board in its place.
