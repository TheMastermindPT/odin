# Create a Roadmap

Use this guide when creating a new effort map in `docs/maps/<effort>.md` or filling an empty map.

## 1. Interview Around Outcomes

Ask focused questions via `ask_user_question`, one at a time, to settle:

1. The kebab-case effort slug (`docs/maps/<effort>.md`) and short title (skip if already named).
2. The product goal: who uses it and what changes for them when it works.
3. The candidate phases, framed by verifiable outcomes: what a person can do when the phase ends, or the concrete technical risk it retires before expensive work. Avoid phases defined only as internal code layers.
4. Real build dependencies: what each candidate item or phase genuinely cannot be built or checked without (for example "needs the stored games"). Keep priority order separate from dependencies.

Never invent dates or effort estimates; write `unknown` when nobody gave them.

## 2. Challenge the Order and Dependencies Before Recommending

Before recommending any sequence, run this order and dependency check in full:

1. Name the single biggest product or technical risk.
2. Name the **first phase where a person uses the product from start to finish** in real use (not isolated or stubbed pieces).
3. List every earlier phase before that first end-to-end phase and mark each one as **`must come first`** or **`can wait`**, with its concrete reason.
4. Separate **map order** (what is worth more first) from **`depends_on`** (only what cannot be built or checked without another item):
   - Every `depends_on` entry on a `slice` or `task`, and every `epic -> epic` dependency, must state what it needs from the other item in `needs`. No concrete reason, no dependency. When genuinely uncertain, keep the dependency and start its `needs` reason with `unsure:` for the developer to settle.
   - Check whether a **small shared piece first** (an agreed data shape or interface) lets two or more open items run side by side instead of waiting on a large item.
   - Keep **likely shared areas** (files, config, or guides two items may both touch) as prose warnings, never as `depends_on`.
   - Run an **adversarial missing-dependency pass**: for each pair of open items called independent, name what would break if the other came later. If something breaks, add the dependency with its `needs` reason (or `unsure:`).
5. Offer **two or three concrete orders**, stating plainly what each order **gains** and what it **costs** (including how many items can run side by side and what holds back the most work). Include the developer's starting order as one option.
6. Recommend one order and explain why. **Recommend keeping the current order when it is sound**; never propose a reorder for its own sake.

If a draft map already exists on disk, run `odin map plan <effort> --text` before recommending and surface `waves`, `width`, `chain`, `holds_back`, any `implied` dependencies (offering to remove them), and any `unsure` entries.

Ask the developer via `ask_user_question` which order they choose. Agreeing on an order never permits code changes.

## 3. Detail Only the Next Phase

Model the agreed order in `docs/maps/<effort>.md` using `schema_version: 1` and valid keys (`id`, `title`, `kind: epic|slice|task`, `status: todo|doing|review|blocked|done`, `depends_on`, optional `needs`, `ref`, `issue`, `owner`):

- **Phase encoding:** A phase is an `epic` whose `depends_on` lists the required items that must finish before it can close (its own `slice` or `task` items do not take `needs` entries). A later phase's items depend on the specific items they need, not on the whole earlier `epic`, unless the reason is the phase outcome itself. Optional items stay out of `depends_on` and are named in the map's prose.
- **Dependency reasons (`needs`):** Add `needs: {"<dep id>": "<what it needs>"}` for every `depends_on` entry on a `slice` or `task`, and for every `epic -> epic` dependency. Prefix uncertain reasons with `unsure:`. Never leave a `needs` value blank or name an id absent from `depends_on` (either makes `odin map check` return `broken`).
- **Next ready work only:** Break only the phases or items about to start (up to `run.max_features` parallel slots) into concrete `slice` or `task` items. Keep later phases lean: an empty `epic` stays as a placeholder in `odin map plan` until detailed, with prose naming its outcome, dependencies, open decisions, and what triggers detailing it.
- **One heading per phase:** Write one prose heading per phase outside the `odin-map` block holding its **Outcome**, **Open decisions**, optional items, likely shared areas (as warnings, not dependencies), and trigger (for later phases). Include a `## Decision History` section recording why this order and its dependencies were chosen and which orders were rejected.
- **Only real refs:** Add `ref` only for files that already exist inside the repository.

### Sample Map File

````markdown
# Launch Roadmap

Goal: let a signed-in user manage work on a live board without manual status tracking.

## p1: Sign in and reach a live workspace

- **Outcome:** A user signs in with their real account and opens an empty workspace backed by the shared board item schema.
- **Open decisions:** Choose session cookie lifetime before starting design.
- **Likely shared areas (warning, not a dependency):** `p1-login` and `p1-model` both update app config and test fixtures.
- **Effort:** unknown

## p2: Create and track items on the board

- **Outcome:** A signed-in user creates, updates, and filters real items on the board and sees them persist across reloads.
- **Open decisions:** Decide whether archived items stay searchable by default.
- **Optional items (not blocking close):** Keyboard shortcut cheat sheet.
- **Trigger to detail:** p1 runs end to end in real use.
- **Effort:** unknown

## p3: Saved board views

- **Outcome:** A signed-in user saves and reopens named board filters.
- **Open decisions:** Decide whether saved views are private or shared by default.
- **Trigger to detail:** p2 persists real board items in daily use.
- **Effort:** unknown

## Decision History

- Chose auth (`p1-login`) and the small shared board schema (`p1-model`) side by side in `p1` before board persistence (`p2`) so both can run in parallel and every board write is scoped to a real user from the start; rejected building an unauthenticated local board first because migrating anonymous data adds throwaway work.

```odin-map
{
  "schema_version": 1,
  "effort": "launch",
  "title": "Launch Roadmap",
  "updated": "2026-12-22T00:00:00Z",
  "items": [
    {
      "id": "p1-login",
      "title": "Implement sign-in flow and session handling",
      "kind": "slice",
      "status": "todo",
      "depends_on": []
    },
    {
      "id": "p1-model",
      "title": "Define board item schema and storage contract",
      "kind": "slice",
      "status": "todo",
      "depends_on": []
    },
    {
      "id": "p1",
      "title": "Phase 1: Sign in and reach a live workspace",
      "kind": "epic",
      "status": "todo",
      "depends_on": ["p1-login", "p1-model"]
    },
    {
      "id": "p2-board",
      "title": "Build persistent board item creation and updates",
      "kind": "slice",
      "status": "todo",
      "depends_on": ["p1-login", "p1-model"],
      "needs": {
        "p1-login": "needs signed-in user id to scope board writes",
        "p1-model": "needs board item schema and storage contract"
      }
    },
    {
      "id": "p2",
      "title": "Phase 2: Create and track items on the board",
      "kind": "epic",
      "status": "todo",
      "depends_on": ["p2-board"]
    },
    {
      "id": "p3",
      "title": "Phase 3: Saved board views",
      "kind": "epic",
      "status": "todo",
      "depends_on": ["p2"],
      "needs": {
        "p2": "needs live persisted board items before saving filter views"
      }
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
6. Return to `SKILL.md` Section 2 (**Validate every edit**) to run `odin map check <effort>` and `odin map plan <effort> --text`, inspect any `implied` or `unsure` entries with the developer, and state explicitly that the change is not committed.
