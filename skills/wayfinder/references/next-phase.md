# Hand Over Ready Phases or Items

Use this guide only from mode-table row 15.

## 1. Pick Ready Phases or Items

Run `odin map plan <effort>` (and `odin map plan <effort> --text` if helpful). It reads `run.max_features` from `.odin/config.json` (default `2`, max `4`) and computes `data.free_slots`.

- If no open `epic` or open item is left, stop and do what row 13 says.
- Read `data.free_slots` for how many ready items to hand over (`data.max_features` minus the items in `doing` or `review`, an `epic` with no items of its own included; never `done` items). Do not count an `epic` container, whose items hold the places, as taking a slot, even though a phase is still described as `under way` when the phase or any of its items is `doing`, `review`, or `done`.
- Read `data.start_now` (open items whose dependencies are all `done` and that are not `doing`, `review`, or `blocked`, in map order; detailed `epic`s expand to their items while empty future `epic`s appear as placeholders). Blocked items are already left out of `data.start_now` and listed in `data.blocked` (they stay in their wave and still hold back what depends on them).
- If `data.start_now` is empty, or `data.free_slots` is `0` (everything left is blocked or under way), stop and do what row 14 says.
- Pick up to `data.free_slots` (at most `run.max_features` total) from the ready items in `data.start_now`:
  - **Priority when slots are few:** Keep the first phase or item that brings the product to real end-to-end use at the front when more items are ready than `data.free_slots` allows.
  - Note what is already under way (if anything), any blocked items from `data.blocked` with what they wait for, `data.holds_back` (what most open items wait on), any `data.unsure` entries touching ready items, and any `data.implied` dependencies worth cleaning up.
  - Surface any likely shared areas listed in the map's prose for items starting side by side as a warning, not a block (real file overlap checks happen at contract approval).

Read each selected phase or item's prose heading in `docs/maps/<effort>.md` to get its **outcome** and its **open decisions**.

## 2. Choose the Next Command for Each Ready Item

For each selected phase or item, check these four conditions strictly in order; the first condition that holds picks the command:

1. **The outcome is unclear** -> `/odin:discover`
2. **The outcome is clear, but how today's code works is not** -> `/odin:research`
3. **A choice with no cheap way back is open** -> `/odin:explore`
4. **None of these** (outcome, codebase behavior, and hard-to-reverse choices are clear) -> `/odin:design`

Build the command line so it carries the map item's `id` and the phase's outcome, for example:

`<chosen command> <item-or-phase-id>: <outcome>`

Show the developer each chosen command (up to the free `run.max_features` slots), why that stage fits, every open decision for each item, and any shared-area warnings. Handing over ready work never permits code changes.

## 3. Check for a Waiting Handoff Before Saving

Run `odin status` (read-only) and inspect `data.handoff`:

- **A handoff is already waiting (`status: "pending"`):** Never replace a waiting handoff. Print every ready command and its open decisions, name the waiting handoff (`data.handoff.next` and its time or artifact), and save nothing.
- **The waiting state cannot be read (`status: "broken"`, or `odin status` fails):** Report the exact diagnostic and save nothing.
- **No handoff is waiting (`status: "none"`):**
  - If the top-priority command is **`/odin:explore`**: print the command and save nothing (along with any other ready commands). Starting `/odin:explore` does not clear a saved handoff in the chain-handoff retire hook, so explore commands are printed only.
  - Otherwise (`/odin:discover`, `/odin:research`, or `/odin:design`): ask via `ask_user_question` whether to save the handoff for the next session (options: save handoff, print only; when handing over several parallel items, saving writes the top-priority command for this session and prints the rest for separate worktrees).
    - If **declined**: print the command and save nothing (along with any other ready commands).
    - If **accepted**: run this command, filling `<next command>` and repeating `--decision` once per open decision (or omitting `--decision` when the item has none). Put each filled value in single quotes and write a single quote inside it as `'\''`, because double quotes let the shell run or drop text from the map:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/handoff.mjs" write --if-absent --next '<next command>' --decision '<open decision>'
```

`--if-absent` refuses (exit 2) when another session saved a handoff in the meantime. Then print the command, any other ready commands, and the waiting handoff, and save nothing.

Never pass `--artifact` for `docs/maps/<effort>.md`. A later edit to another phase on the map would otherwise make the saved handoff read as changed.

## 4. Close

Print each ready command, its `id`, its open decisions, any shared-area warnings, what is already under way (if any), whether the handoff was saved (or why it was not saved), and remind the developer to run `/clear` first if starting the next stage in a fresh session (and to run parallel items in separate worktrees).
