# Create a Roadmap

Use this guide when creating a new effort map in `docs/maps/<effort>.md` or filling an empty map.

## 1. Interview Around Outcomes

Ask focused questions via `ask_user_question`, one at a time, to settle:

1. The kebab-case effort slug (`docs/maps/<effort>.md`) and short title (skip if already named).
2. The product goal: who uses it and what changes for them when it works.
3. The candidate phases, framed by verifiable outcomes: what a person can do when the phase ends, or the concrete technical risk it retires before expensive work. Avoid phases defined only as internal code layers.

Never invent dates or effort estimates; write `unknown` when nobody gave them.

## 2. Challenge the Order Before Recommending

Before recommending any sequence, run this order check in full:

1. Name the single biggest product or technical risk.
2. Name the **first phase where a person uses the product from start to finish** in real use (not isolated or stubbed pieces).
3. List every earlier phase before that first end-to-end phase and mark each one as **`must come first`** or **`can wait`**, with its concrete reason.
4. Offer **two or three concrete orders**, stating plainly what each order **gains** and what it **costs**. Include the developer's starting order as one option.
5. Recommend one order and explain why. **Recommend keeping the current order when it is sound**; never propose a reorder for its own sake.

Ask the developer via `ask_user_question` which order they choose. Agreeing on an order never permits code changes.

## 3. Detail Only the Next Phase

Model the agreed order in `docs/maps/<effort>.md` using `schema_version: 1` and today's keys (`id`, `title`, `kind: epic|slice|task`, `status: todo|doing|review|blocked|done`, `depends_on`, optional `ref`, `issue`, `owner`):

- **Phase encoding:** A phase is an `epic` whose `depends_on` lists the required items that must finish before it can close. The first items of a later phase depend on the earlier `epic`. Optional items stay out of `depends_on` and are named in the map's prose.
- **Next phase only:** Break only the next phase into concrete `slice` or `task` items. Keep later phases lean: an `epic` (plus one placeholder item only when needed to express a clear dependency) with prose naming its outcome, dependencies, open decisions, and what triggers detailing it.
- **One heading per phase:** Write one prose heading per phase outside the `odin-map` block holding its **Outcome**, **Open decisions**, optional items, and trigger (for later phases). Include a `## Decision History` section recording why this order was chosen and which orders were rejected.
- **Only real refs:** Add `ref` only for files that already exist inside the repository.

### Sample Map File

````markdown
# Launch Roadmap

Goal: let a signed-in user manage work on a live board without manual status tracking.

## p1: Sign in and reach a live workspace

- **Outcome:** A user signs in with their real account and opens an empty workspace in the running app.
- **Open decisions:** Choose session cookie lifetime before starting design.
- **Effort:** unknown

## p2: Create and track items on the board

- **Outcome:** A signed-in user creates, updates, and filters real items on the board and sees them persist across reloads.
- **Open decisions:** Decide whether archived items stay searchable by default.
- **Optional items (not blocking close):** Keyboard shortcut cheat sheet.
- **Trigger to detail:** p1 runs end to end in real use.
- **Effort:** unknown

## Decision History

- Chose auth-backed empty workspace (`p1`) before board persistence (`p2`) so every board write is scoped to a real user from the start; rejected building an unauthenticated local board first because migrating anonymous data adds throwaway work.

```odin-map
{
  "schema_version": 1,
  "effort": "launch",
  "title": "Launch Roadmap",
  "updated": "2026-12-14T00:00:00Z",
  "items": [
    {
      "id": "p1-login",
      "title": "Implement sign-in flow and session handling",
      "kind": "slice",
      "status": "todo",
      "depends_on": []
    },
    {
      "id": "p1",
      "title": "Phase 1: Sign in and reach a live workspace",
      "kind": "epic",
      "status": "todo",
      "depends_on": ["p1-login"]
    },
    {
      "id": "p2-board",
      "title": "Build persistent board item creation and updates",
      "kind": "slice",
      "status": "todo",
      "depends_on": ["p1"]
    },
    {
      "id": "p2",
      "title": "Phase 2: Create and track items on the board",
      "kind": "epic",
      "status": "todo",
      "depends_on": ["p2-board"]
    }
  ]
}
```
````

## 4. Confirm, Warn on Branch, and Write

1. Show the complete proposed `docs/maps/<effort>.md` to the developer. If an old roadmap document exists and the developer chose to start new, show in the same write question how its status list is replaced by a pointer to `docs/maps/<effort>.md` (when the old document also holds rules or policy, replace only its status table and dependency drawing and keep all rules and policy intact).
2. Check the current branch against the default branch (`git --no-optional-locks symbolic-ref --short HEAD` and `git --no-optional-locks symbolic-ref --short refs/remotes/origin/HEAD`; the second prints `origin/<name>`, so compare `<name>`). If checked out on a branch other than the default branch, warn that the map change will live only on that branch; if the default branch is unknown or HEAD is detached (no branch checked out), say so and name the exact checkout or branch where the file lands.
3. Ask via `ask_user_question` whether to write `docs/maps/<effort>.md` (and the old-document pointer edit, if an old roadmap document exists): a yes writes both, a no writes neither. Edit nothing without a yes.
4. On approval, write `docs/maps/<effort>.md` with the current UTC ISO timestamp in `updated` and apply the agreed old-document edit, if any.
5. If the developer settled a major ordering trade-off worth preserving across sessions, offer to record it with `odin decide --target docs/maps/<effort>.md --choice '<chosen order and why>' --rejected '<rejected order>' --owner human --source 'wayfinder create'`. Put each filled value in single quotes and write a single quote inside it as `'\''`, because double quotes let the shell run or drop text from the map.
6. Return to `SKILL.md` Section 2 (**Validate every edit**) to run `odin map check <effort>` and state explicitly that the change is not committed.
