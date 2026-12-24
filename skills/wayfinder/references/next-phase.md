# Hand Over Ready Phases or Items

Use this guide only from mode-table row 15.

## 1. Pick Ready Phases or Items

Run `odin map plan <effort>`. It reads `run.max_features` from `.odin/config.json` (default `2`, max `4`) and computes `data.free_slots`.

- No open `epic` or item left: stop (row 13).
- `data.free_slots` counts free places (`data.max_features` minus `doing` or `review` items, an `epic` with no items of its own included; never `done` items). Do not count an `epic` container as taking a slot, even when a phase is `under way` (`doing`, `review`, or `done`).
- Read `data.start_now` (unblocked `todo` items in map order; `data.blocked` lists blocked ones). If `data.start_now` is empty or `data.free_slots` is `0` (everything left is blocked or under way), stop (row 14).
- Pick up to `data.free_slots` (at most `run.max_features` total) from the ready items in `data.start_now`, keeping the first item that brings real end-to-end use first when ready items exceed `data.free_slots`.
- Note what is under way, `data.blocked` with what each waits for, `data.holds_back`, `data.unsure` on ready items, `data.implied` deps, and any prose shared-area warnings (not blocks). Read each chosen item's heading in `docs/maps/<effort>.md` for its **outcome** and **open decisions**.

## 2. Choose the Next Command for Each Ready Item

For each selected item, take the first matching command:

1. **The outcome is unclear** -> `/odin:discover`
2. **The outcome is clear, but how today's code works is not** -> `/odin:research`
3. **A choice with no cheap way back is open** -> `/odin:explore`
4. **None of these** -> `/odin:design`

Build the command line so it carries the map item's `id` and the phase's outcome: `<chosen command> <id>: <outcome>`.

Show each command, why that stage fits, its open decisions, and shared-area warnings. Handing over ready work never permits code changes.

## 3. Check for a Waiting Handoff Before Saving

Run `odin status` and inspect `data.handoff`:

- **`status: "pending"`:** Never replace a waiting handoff. Print the ready commands and open decisions, name the waiting handoff (`data.handoff.next`, time or artifact), and save nothing.
- **The waiting state cannot be read (`status: "broken"`, or `odin status` fails):** Report the exact diagnostic and save nothing.
- **`status: "none"`:**
  - If the top-priority command is **`/odin:explore`**: print the command and save nothing (explore does not retire a saved handoff).
  - Otherwise (`/odin:discover`, `/odin:research`, or `/odin:design`): ask via `ask_user_question` whether to save the handoff for the next stage (options: save handoff, print only; when more than one item is ready, saving stores the top-priority command and prints the others).
    - If **declined**: print the command and save nothing.
    - If **accepted**: run this command, repeating `--decision` once per open decision (omit when none). Put each value in single quotes and write any single quote inside it as `'\''`:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/handoff.mjs" write --if-absent --next '<next command>' --decision '<open decision>'
```

`--if-absent` refuses (exit 2) if a handoff was saved meanwhile. Never pass `--artifact` for `docs/maps/<effort>.md`.

## 4. Close

Print each ready command, its `id`, open decisions, shared-area warnings, what is under way, and whether the handoff was saved (or why not). Remind the developer to run `/clear` first when starting the next stage in this window.

**One item and one window by default:** Default to one item at a time, in the folder the developer is in, on its own branch, with no linked worktree and no second window or session. Name a linked worktree only when the developer says they want more than one item at the same moment, and state why beside it: a worktree keeps the two items' files apart, never the developer's windows. Never tell the developer to open another window or session: several ready items are led from this window in the main checkout with `odin run --worktree=<path>` (`odin-commands.md`, **Several features from one window**). `odin run` cannot create a worktree, run `/odin:discover` or `/odin:explore`, or start a branch that has no document yet (`odin next` stops at `state: "start"`). For each new item with no document yet, first create its linked worktree (with the developer's yes) and write its first document naming that branch here (a complete `discover` brief, a `research` or `solutions` brief, or a feature `intent.md`); once that exists, `odin run --worktree=<path>` takes over from this window.
