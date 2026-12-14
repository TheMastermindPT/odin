# Hand Over the Next Phase

Use this guide only from mode-table row 15.

## 1. Pick the Next Phase

Identify the **next phase**: the first open `epic` in map order in `docs/maps/<effort>.md` that waits for no other open `epic`, directly or through its items. If no open `epic` is left, stop and do what row 13 says. If the phase is blocked, or it or one of its items is already under way (the phase or any of its items is `doing`, `review`, or `done`), stop and do what row 14 says.

Read that phase's prose heading in `docs/maps/<effort>.md` to get its **outcome** and its **open decisions**.

## 2. Choose the One Next Command

Check these four conditions strictly in order; the first condition that holds picks the command:

1. **The outcome is unclear** -> `/odin:discover`
2. **The outcome is clear, but how today's code works is not** -> `/odin:research`
3. **A choice with no cheap way back is open** -> `/odin:explore`
4. **None of these** (outcome, codebase behavior, and hard-to-reverse choices are clear) -> `/odin:design`

Build the command line so it carries the map item's `id` and the phase's outcome, for example:

`<chosen command> <phase-id>: <phase outcome>`

Show the developer the chosen command, why that stage fits, and every open decision for the phase. Handing over a phase never permits code changes.

## 3. Check for a Waiting Handoff Before Saving

Run `odin status` (read-only) and inspect `data.handoff`:

- **A handoff is already waiting (`status: "pending"`):** Never replace a waiting handoff. Print the next command and its open decisions, name the waiting handoff (`data.handoff.next` and its time or artifact), and save nothing.
- **The waiting state cannot be read (`status: "broken"`, or `odin status` fails):** Report the exact diagnostic and save nothing.
- **No handoff is waiting (`status: "none"`):**
  - If the chosen command is **`/odin:explore`**: print the command and save nothing. Starting `/odin:explore` does not clear a saved handoff in the chain-handoff retire hook, so explore commands are printed only.
  - Otherwise (`/odin:discover`, `/odin:research`, or `/odin:design`): ask via `ask_user_question` whether to save the handoff for the next session (options: save handoff, print only).
    - If **declined**: print the command and save nothing.
    - If **accepted**: run this command, filling `<next command>` and repeating `--decision` once per open decision (or omitting `--decision` when the phase has none). Put each filled value in single quotes and write a single quote inside it as `'\''`, because double quotes let the shell run or drop text from the map:

```bash
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/handoff.mjs" write --if-absent --next '<next command>' --decision '<open decision>'
```

`--if-absent` refuses (exit 2) when another session saved a handoff in the meantime. Then print the next command, name the waiting handoff, and save nothing.

Never pass `--artifact` for `docs/maps/<effort>.md`. A later edit to another phase on the map would otherwise make the saved handoff read as changed.

## 4. Close

Print the next command, the phase `id`, its open decisions, whether the handoff was saved (or why it was not saved), and remind the developer to run `/clear` first if starting the next stage in a fresh session.
