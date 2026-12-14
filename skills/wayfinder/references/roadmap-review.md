# Review a Roadmap

Use this guide for phase-level roadmap reviews, not for routine progress inside an open phase.

## 1. Confirm a Review Trigger Applies

A roadmap review runs only when at least one of these triggers holds:

1. **Mode-table row 11:** A phase (`epic`) that has items has all of them `done` while the phase itself is not closed, or a `done` item comes before unfinished work.
2. **Risk shift:** A test, spike, or new decision changed the project's main risk or invalidated an assumption in the remaining order.
3. **Developer request:** The developer explicitly asks to review the roadmap order.

When one slice is `done` and the next slice is `todo` on the same active branch inside an open phase, do **not** run a roadmap review; use mode-table row 12 or row 14 instead.

## 2. Inspect What Changed

1. Run `odin map check <effort>` and `odin board --map <effort> --text`.
2. Inspect `.odin/artifacts/` and recent commits if needed to see what finished since the map's `updated` timestamp.
3. Present a concise factual summary of what changed:
   - Which phase or items finished and which open `epic` is ready to close;
   - Any newly closed or newly surfaced open decisions;
   - Any drift, unmapped features, or out-of-order work;
   - Whether the project's biggest remaining risk has shifted.

## 3. Keep or Adjust the Remaining Order

1. Evaluate the remaining open phases against what was learned:
   - When the developer asked for the review, run the full order check over the unfinished phases even with no new evidence. When the review was triggered by row 11, run this order check only when the main risk or an assumption in the remaining order changed.
   - **Order check:** Name the **first phase where a person uses the product from start to finish** in real use, and mark each earlier unfinished phase as **`must come first`** or **`can wait`** with its reason. When the check fails (deferrable work sits before real end-to-end use, or the main risk shifted), offer **two or three concrete orders**, stating plainly what each order **gains** and what it **costs**, and recommend one (including keeping the current order as an option). **Recommend keeping the current order when it is sound.** When keeping the current order (whether after the check passes or in a row-11 review with no risk or assumption shift), show only the status closures (closing any finished `epic`) and the next phase to detail.
2. Ask the developer via `ask_user_question` whether to keep the order or switch to one of the alternatives. The developer decides; agreeing on an order never permits code changes.
3. Detail only the next open phase that is about to start (breaking it into required items listed in its `epic`'s `depends_on`, with optional items named in prose). Keep later phases lean (outcome, dependencies, open decisions, trigger to detail). Never invent dates or effort estimates; write `unknown` when nobody gave them.
4. Append any ordering change and its reason to `## Decision History` in the map's prose without deleting prior entries.

## 4. Confirm, Warn on Branch, and Write

1. Show the exact proposed edits to `docs/maps/<effort>.md` (statuses, any reordered phases, next-phase items, and `## Decision History`).
2. Check the current branch against the default branch (`git --no-optional-locks symbolic-ref --short HEAD` and `git --no-optional-locks symbolic-ref --short refs/remotes/origin/HEAD`; the second prints `origin/<name>`, so compare `<name>`). If checked out on a branch other than the default branch, warn that the map change will live only on that branch; when the default branch is unknown or HEAD is detached (no branch checked out), say so and name where the change lands.
3. Ask via `ask_user_question` before modifying `docs/maps/<effort>.md` (apply edits, adjust first, cancel). Edit nothing without a yes.
4. On approval, edit only the agreed parts of `docs/maps/<effort>.md`, keeping unrelated prose intact and updating `updated` to the current UTC ISO timestamp. If the order changed, offer to record the decision with `odin decide --target docs/maps/<effort>.md --choice '<decision>' --rejected '<alternative>' --owner human --source 'wayfinder review'`. Put each filled value in single quotes and write a single quote inside it as `'\''`, because double quotes let the shell run or drop text from the map.
5. Return to `SKILL.md` Section 2 (**Validate every edit**) to run `odin map check <effort>` and state explicitly that the change is not committed.
