---
name: wayfinder
description: Create, reorganise, review, update, check, sync, import, or publish a Wayfinder effort map in docs/maps/<effort>.md, hand over the next project phase, and render the deterministic odin board. Use when deciding project phase order, turning a goal or an existing roadmap document into a Wayfinder map, reviewing the roadmap after a phase ends, checking worktree and slice drift, syncing GitHub issue status offline, or opening the deterministic board.
argument-hint: "[effort-slug] [create|reorg|review|sync|publish|import|board]"
allowed-tools: Read, Write, Edit, Bash(*), Glob, Grep, ask_user_question
shell-timeout: 15
---

# Wayfinder

## Read First

READ `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` and `${CLAUDE_PLUGIN_ROOT}/skills/_shared/maps-and-guidance.md` before starting. `maps-and-guidance.md` defines `odin map`, `odin import-map`, and `odin board`; **Workspace And Authority** in `candidate-workflow.md` owns the rule that every GitHub write is asked first. This skill manages tracked effort maps under `docs/maps/<effort>.md` and reads live status and git state; it never edits application source code or fabricates approvals.

## Shared Rules

Apply these rules in every mode:

- **No silent edits:** Creating, updating, reorganising, and reviewing edit nothing without an answer from the developer. Show the proposed map (and any old-document edit) and ask via `ask_user_question` before writing.
- **Branch and commit honesty:** Before writing a map on a branch other than the default branch, warn that the map change will live only on that branch. When the default branch is unknown or no branch is checked out, say so and name where the change lands. After writing, run `odin map check <effort>` and state that the change is not committed.
- **Hard limits:** Never invent dates or effort estimates; write `unknown` when nobody gave them. Agreeing on a roadmap order never permits code changes. Status lives only in the map; never keep a second status table beside it.
- **Order vs dependency:** Map order says what is worth more first. `depends_on` says only what cannot be built or checked without another item. Every `depends_on` entry on a `slice` or `task`, and every `epic` depending on another `epic`, carries a `needs` reason (`needs: {"<dep id>": "<what it needs>"}`). No concrete reason, no dependency; start an uncertain reason with `unsure:`. An `epic`'s own member items (`slice` or `task` in its `depends_on`) do not take `needs` entries.
- **Phase shape (`schema_version: 1`):** A phase is an `epic` whose `depends_on` lists the required items that must finish before it can close (optional items stay out of `depends_on` and are named in the map's prose). A later phase's items depend on the specific items they need, not on the whole earlier `epic`, unless the reason is the phase outcome itself. Likely shared areas or file overlaps are warnings in prose, never dependencies. An `epic` with items is a container: `odin map plan` expands dependencies on it to its items and leaves it out of `waves`, `width`, and `chain` (an empty future `epic` stays as a placeholder). A phase is `under way` when the phase or any of its items is `doing`, `review`, or `done`. Each phase's outcome, open decisions, shared-area warnings, and decision history live in the map's prose outside the `odin-map` block, one heading per phase.

## 1. Choose the Mode

Inspect `$ARGUMENTS` and check `docs/maps/` and any existing roadmap document read-only. "The chosen map" is the only map under `docs/maps/`, the map named in `$ARGUMENTS`, or the developer's answer to row 6. Once the map is chosen, judge rows 7 to 15 with `odin map check <effort>`, `odin map plan <effort> --text`, and `odin board --map <effort> --text` (without `--map`, several maps print only a list and no disagreement).

Read this table from the top; the first row that fits wins. Each reading must end: a row whose offer the developer has just declined is passed over for the rest of this run.

| # | Situation | What Wayfinder does |
| --- | --- | --- |
| 1 | The words ask for sync, import, publish or the board | that mode, as today (Section 4 for GitHub, Section 5 for the board) |
| 2 | `docs/maps/` cannot be read | reports the error and stops |
| 3 | No map, and an old roadmap document exists | offers to reorganise from it (Section 2, Reorganise) or to start new (Section 2, Create) |
| 4 | The words ask to create, or name an effort that has no map file | names the existing maps, if any, and offers to create the new one (Section 2, Create) |
| 5 | No map and no roadmap document | says so and offers to create one (Section 2, Create) |
| 6 | More than one map and none named | asks which one via `ask_user_question`, then goes on with row 7 |
| 7 | The chosen map exists but is broken | reports the errors and fixes them with the developer first |
| 8 | The words ask to reorganise, review or update | that mode (Section 2, Reorganise, Review or Update statuses) |
| 9 | The chosen map has no items | create, filling this map (Section 2, Create) |
| 10 | It has open items but no open phase | offers to reorganise them into phases (Section 2, Reorganise) |
| 11 | A phase that has items has all of them done but is not closed, or a done item comes before unfinished work | review (Section 2, Review) |
| 12 | The board reports any other disagreement | today's status update step (Section 2, Update statuses), with no review; `needs-missing` notes alone do not trigger this row |
| 13 | Every item is done | says the roadmap is complete and asks whether there is a next phase |
| 14 | No unblocked item in `start_now` is ready to start, or active work already fills `run.max_features` slots (from `.odin/config.json`, default 2) | shows what is under way, what is blocked and what it waits for, with no handover; offers Update statuses (Section 2) when finished work or a feature missing from the map is visible |
| 15 | None of these | names up to `run.max_features` ready phases or items from `start_now` (filling free slots) and offers the handover (Section 3) |

Edge cases fixed by this order:

- Two maps and `create`, or two maps and an unused effort name, hit row 4 before row 6.
- No map and `review`, `launch reorg`, or `create launch` hit row 3 when an old roadmap document exists, else row 4 or row 5.
- A map imported from GitHub with only tasks hits row 10.
- A phase with no items yet never triggers row 11.
- Row 11 passes over any `uncertain` note recorded as accepted in `## Decision History`, so ready work can still be handed over.
- `needs-missing` notes from `odin map check` or `odin board` alone do not trigger row 12: they are handled when the map is next reorganised or reviewed, when the developer asks, or during Validate every edit; `unsure:` entries surface in `odin map plan`.

## 2. Roadmap Modes and Status Updates

### Create a roadmap

Read `${CLAUDE_PLUGIN_ROOT}/skills/wayfinder/references/roadmap-create.md` and follow every step, then run **Validate every edit**.

### Reorganise an existing roadmap

Read `${CLAUDE_PLUGIN_ROOT}/skills/wayfinder/references/roadmap-reorg.md` and follow every step, then run **Validate every edit**.

### Review a roadmap

Read `${CLAUDE_PLUGIN_ROOT}/skills/wayfinder/references/roadmap-review.md` and follow every step, then run **Validate every edit**.

### Update statuses (no review)

Use this step from row 8, 12, or 14 when updating statuses or resolving drift that does not require a phase-level review:

1. Run `odin map check <effort>` and `odin board --map <effort> --text`.
2. Inspect any reported drift (such as a map item marked `doing`, `review`, or `done` whose linked slice is unapproved, or a `todo` item whose branch is already active) and any feature slices from `odin status --all` that are not yet on the map.
3. Never change map statuses silently. Show the observed drift and ask the developer via `ask_user_question` which status or item updates to apply.
4. Before writing, check the branch rule in **Shared Rules**. Edit only the agreed fields in `docs/maps/<effort>.md`, keeping human prose outside the ```` ```odin-map ```` block intact, and update `updated` to the current UTC ISO timestamp.

### Validate every edit

After creating, reorganising, reviewing, or updating a map, always run:

`odin map check <effort>` and `odin map plan <effort> --text`

- `acceptable` (exit 0): show the plan summary (`start_now`, `waves`, `width`, `chain`, `holds_back`, and any `implied` or `unsure` entries), remind the developer that the change is not committed, then read the mode table again from row 8 after a repair from row 7 (so the developer's request still runs), or from row 9 after any other edit (entering Section 3 only from row 15; or report completion).
- `uncertain` (exit 0): surface every diagnostic (such as a `done` item depending on a non-`done` item, or a `needs-missing` dependency with no `needs` reason) and ask whether to adjust the map or keep it as noted. If kept as noted, record the accepted note in `## Decision History` (so row 11 passes over it) and read the mode table again from row 8 after a repair from row 7, or from row 9 after any other edit. Remind the developer that the change is not committed.
- `broken` (exit 2): fix every reported error (syntax, unknown key, cycle, duplicate id or issue, missing or escaping `ref`, or a `needs` key absent from `depends_on` or with a blank value) and re-run `odin map check <effort>` until it clears.

## 3. Hand Over Ready Work

Enter this section only from row 15 of the mode table. Read `${CLAUDE_PLUGIN_ROOT}/skills/wayfinder/references/next-phase.md` and follow every step to route and hand over ready phases or items.

## 4. Sync, Import, or Publish with GitHub

For sync or publish, if multiple maps exist under `docs/maps/` and `$ARGUMENTS` does not name one, list them and ask which effort to work on via `ask_user_question`. Never guess.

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
2. Show the developer the exact list of issues that will be created or updated from the dry-run output, along with the exact command `odin map publish <effort> --apply`. A new issue lists what its item depends on and the reason from `needs`, or says that the map gives none. Publish never changes the text of an existing issue, only its title; when a reason changes later, edit the issue by hand.
3. Ask one `ask_user_question` with explicit confirmation options (publish with `--apply`, keep local only). Never run `--apply` without an affirmative answer.
4. On approval, run `odin map publish <effort> --apply`. The outward-action approval hook also prompts for enforced confirmation; never try to bypass it. Created issue numbers are written back and re-checked before any existing issue titles are updated (stopping as `broken` with `no title updated:` if the re-check fails). If declined or if `gh` fails, stop and report the exact output (idempotency markers ensure a later retry will not duplicate created issues).
5. Re-run `odin map check <effort>` after issue numbers are written back.

## 5. Show the Board

Run one of:

- `odin board [--map <effort>]` to write `.odin/board.html` (add `--open` only if the developer asked to open it in a browser).
- `odin board [--map <effort>] --stdout` when rendering inline (for example with T3 `html_render`, passing `data.html` without modifying `.odin/board.html`).
- `odin board [--map <effort>] --text` for plain-text terminal output.

If `odin board` returns `mode: "map-list"` (multiple maps, no `--map`), show the list and ask which map to display. If it exits `2` (`broken`), report the diagnostics and stop; never render a hand-written board in its place.
