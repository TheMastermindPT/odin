# Candidate Workflow

Read this before shaping, executing, reviewing, revising, or validating a slice.
This file owns the workflow contract; callers select steps, not weaker gates.
Repository guidance and tool permissions still apply. This is an agent protocol,
not an execution sandbox or a mechanically enforced approval service.

## The odin Command

Run it as bare `odin <command>` (the plugin's `bin/` is on the Bash tool's PATH;
`odin --help` lists the commands, `odin <command> --schema` prints one's output
schema). Each call prints one JSON envelope. Check its `contract` is `1`: any
other value, or output that is not one envelope, is broken. Exit 0 is ok, exit 1
is findings or a question to act on, and exit 2 or `status: "broken"` is a
broken gate, never a pass: keep its `diagnostics` and stop.
`odin reprove-red` re-proves a slice's red and takes a `data.reprove` line of
`odin preflight` unchanged; its `uncertain` verdict is never proof (validate
owns how each verdict is reported). `--repeat <n>` (1 to 5, placed before the
line) runs it n times, each in a fresh scratch copy; a test red in some runs
only is `flaky`, never proof either.
Each line names its runner: pytest, vitest, or Playwright for a spec that the
nearest `playwright.config.*` covers (inside its literal `testDir`, else its
folder). Playwright runs from the config's folder and writes its JSON report
through `--env PLAYWRIGHT_JSON_OUTPUT_FILE={report}`. When vitest could also run
the spec and the config has no literal `testDir`, the line stops before `--` and
a `runner ambiguous` diagnostic says why; no runner is guessed.
An optional `.odin/config.json` at the repository root overrides detection:
`{"version": 1, "runners": [{"match": "web/tests/e2e/**", "runner": "playwright", "root": "web"}]}`.
The first entry whose `match` glob (`*`, `**`, `?`, from the root) matches a test
names its runner (`vitest`, `playwright` or `pytest`) and the folder it runs
from (`"."` for the root). It only picks a known runner, never a command. A
file that is not valid JSON, has another `version`, an unknown key or a bad
entry makes `odin preflight` and `odin reprove-red` broken, naming the problem.
`odin doctor` checks the environment read-only: Node and type stripping, git
and the repository, `core.longpaths` (Windows), `core.autocrlf` (information),
the detected runners and their ambiguities, `.odin/config.json`, the Python
`.venv` and editable installs pointing outside the repository, and
`.odin-lanes.json`. Each `data.checks` entry is `ok`, `problem` or `unknown`
(never read as ok): all ok is `acceptable`, an unknown is `uncertain`, any
problem is `changes-required` (exit 1). A malformed config is a problem check,
not a broken call; `data.lines` holds one readable line per check.
`odin stats [--since <date>] [--branch <name>]` reports, read-only and without
judging, the cycle log's stage, cycle and waiting minutes per branch, run minutes
and brief sizes per agent, review yield per reviewer, and the mechanism-scout runs
and triage outcome (`fixed — mechanism:` versus `fixed — patch:`). A section with
no data is `unavailable` with its reason, never 0.
`odin scan --range <A..B | A...B> | --all | --staged [--audit [--audit-timeout <seconds>]]`
is the read-only secrets and supply-chain gate: secret and `lockfile-drift`
findings report only `{ file, line, rule_id, suppressed }` and never print a
matched value or line (`--range` and `--staged` check npm-family lockfile drift;
`--audit` opts into a local vulnerability auditor over the current lockfiles and
adds `advisory`, `severity` and `blocking`). Any unsuppressed blocking finding
(`high`/`critical` advisories, secrets, drift) is `changes-required`; an
`unreadable` or `too-large` (> 2 MiB) file or an `audit.status: "unknown"` run
is `uncertain`, never clean; a bad `.odin/config.json`, bad `--audit-timeout` or
unreadable `ODIN_PRIVATE_TERMS` is broken. `.odin/config.json`
`"secrets": {"allow": [{"path", "rule_id", "reason"}]}` marks accepted findings
suppressed (still listed); `unreadable` and `too-large` can never be allowed.
`odin status` prints a resume card (`data.lines`) and writes nothing: the branch
and HEAD, the current feature's intent and slices with their read-only approval
state, active flat briefs, the last stage on this branch, a pending handoff,
pending issue drafts and one `data.next` (`{ action, reason, target }`).
Missing data is `unavailable`, an empty answer `none`. It is a report, never a
gate: an ok run is always exit 0. A `next.action` of `reconcile` (something
broken or contradictory) is resolved before anything else; `handoff` is the
pending step the last stage handed on. `next` is a pointer, never proof; the
gates above still decide.

`odin status --all` prints a read-only fleet view across every worktree (`git --no-optional-locks worktree list --porcelain`), resolving `.odin/` from the main checkout when a linked worktree's `.odin/` is absent or gitignored while keeping unreadable, bare, or prunable worktrees visible as `unknown (<why>)`. Per worktree it reports `waiting_on` (`human (asked <age> ago)` when an open ask marker is newer than the worktree's latest dated cycle record, else `lead` on a pending handoff or a `reconcile`, `approve`, or `re-approve` targeting `.odin/artifacts/**`, `.odin/decisions/**`, `docs/maps/**`, `docs/spec/**`, or `docs/adr/**`, else `unknown`), offline `behind_base` against `@{upstream}`, else `origin/HEAD`, else `main` (always naming the compared ref, listing target-changed spec, brief, and decision paths since merge-base, and noting `fetch to see newer remote changes`), and `rebase` (`ready`, `blocked (<files>)` only when a dirty or untracked file also changed on target since merge-base, or `unknown`). Across the fleet it flags concrete write-set overlaps between branch-owned active slices (`current_by: "branch"`) and brief drift where distinct worktrees hold different `intent.md` hashes for the same feature. `odin status --brief` prints a deterministic 4-line summary for Lead and worker handoffs: (1) branch, short SHA, and dirty counts; (2) latest `preflight` and `reprove-red` verdicts from `<git-dir>/odin/verdicts.jsonl` (marked `stale` when `HEAD` moved past the recorded commit, `(pin)` for `--expect green`, `unavailable: no verdict recorded` when absent, or `broken: <why>` when unreadable); (3) committed touched-file count and top 3 paths since merge-base (or `unavailable` with no base ref or commit); and (4) `next` action, `decisions` count since the brief last changed (with a `(N unreadable)` suffix when corrupt log files were skipped, or `broken` when the log home cannot be read), and a warning when any approved file has `provenance: "none"`. Passing `--all` and `--brief` together is broken (exit 2).

`odin decide --target <artifact path> --choice "<text>" [--rejected "<text>"]... --owner human|lead --source "<where it was said>" [--cites <path:line>]...` records one durable feature or slice decision as an immutable dated file under `.odin/decisions/log/` (conflict-free across parallel worktrees, separate from standing decisions in `.odin/decisions/<key>.md`, so it never touches `CLAUDE.md`, never suppresses architectural-review findings, and never runs `regen-decisions-index.mjs`). When `.odin/decisions/log/` is gitignored in a linked worktree, `odin decide`, `odin packet`, and `odin status --brief` share one log home in the main checkout so decisions stay visible across worktrees. `--target` must name an existing file under `.odin/artifacts/**`, `docs/spec/**`, or `docs/adr/**`; `--cites` entries use `<repo-relative-path:line>`. It is a judging command: exit 0 (`acceptable`) writes the decision; exit 1 (`changes-required`, nothing written) blocks `--owner human` when no fresh human answer is recorded in this worktree (`last-answer.json` within 15 minutes) or when any field triggers the secret gate (including `ODIN_PRIVATE_TERMS`, reporting `{ field, rule_id }` only, never echoing matched text); exit 2 (`broken`, nothing written) reports bad arguments, missing or disallowed targets, malformed cites, or unreadable git state. Use `--owner human` only in the session and worktree where the human actually answered: a lead or coordinator relays human decisions or logs its own coordination choices with `--owner lead` and never fabricates `--owner human` on another agent's behalf. Logged decisions feed `odin packet` in `build`, `intent`, and `candidate` modes (Section 4 "Decisions touching this slice", which prints `- not available: unreadable decision log file(s)` rather than `- none` when corrupt files were skipped, and Section 6 "Already rejected" memory, matched by `--target` and `--cites`, even before code files are touched) and `odin status`; `odin packet --mode scout` never reads `.odin/decisions/log/` so mechanism scouts stay unanchored.

`odin map check [<effort>]` validates tracked Wayfinder effort maps at `docs/maps/<effort>.md` (or every `docs/maps/*.md` when `<effort>` is omitted). Each map holds prose plus exactly one fenced ```` ```odin-map ```` JSON block (`schema_version: 1`, `effort` matching the filename, `title`, ISO `updated`, and `items` with `id`, `title`, `kind: epic|slice|task`, `status: todo|doing|review|blocked|done`, `depends_on`, and optional `ref`, `issue`, and `owner: human|lead|worker`). It is a judging command: exit 2 (`broken`) flags missing, duplicate, or unterminated blocks, invalid JSON or schema violations, unknown keys, duplicate ids or issue numbers, dependency cycles (named), missing or repo-escaping `ref` paths, or an unreadable `docs/maps/` folder; exit 0 with `uncertain` flags any `done` item that depends on a non-`done` item; exit 0 with `acceptable` means every checked map is valid. `odin board [--map <effort>] [--text]` composes `odin status --all`, the selected map, and per-worktree branch commits (`<base>..HEAD` via `git --no-optional-locks log`, or `null` with a diagnostic when no base ref exists, never borrowing `main`'s commits) deterministically inside a contract-1 JSON envelope (`data.board`, `data.lines`, `data.text`), never inventing fields and never overriding hand-set map statuses (slice or worktree disagreements surface as drift notes). With 0 maps it renders the feature and slice view, with 1 map it picks that map automatically, and with more than 1 map and no `--map` it lists them without guessing. When a map has linked GitHub `issue` numbers, it reads `.odin/maps/<effort>.snapshot.json` offline (`snapshot from <time>`), or notes `run odin map sync <effort>` when absent. By default `odin board` writes a self-contained, zero-JS, CSP-locked HTML board (`default-src 'none'; style-src 'unsafe-inline'`, `<details>` expandables, `--odin-*` theme variables with `color-scheme: light dark`) to `.odin/board.html` on explicit runs only; `--stdout` skips writing the file and returns the HTML in `data.html` (for inline T3 `html_render`), `--text` skips writing the file and returns plain text only, and `--open` opens `.odin/board.html` in the default browser (`--open`, `--stdout`, and `--text` are mutually exclusive, exit 2).

`odin map sync <effort>` is read-only against GitHub: it fetches the current state of every linked `issue` in `docs/maps/<effort>.md` via `gh` and writes a timestamped offline snapshot to `.odin/maps/<effort>.snapshot.json`. `odin map publish <effort> [--apply]` is dry-run by default and never writes to GitHub without `--apply`: it validates the map, runs the pre-send secret and personal-path gate over every outgoing title and body (exit 2, zero echo on any hit), uses `<!-- odin-map:<effort>:<id> -->` markers so retries never create duplicate issues, writes created issue numbers back into the `odin-map` block while preserving outside prose, and re-checks the map before PATCHing any existing issue titles (stopping as `broken` with `no title updated:` if the re-check fails). Because `--apply` writes to GitHub, ask the developer first via `ask_user_question`; the outward-action approval hook also prompts on `odin map publish --apply`. `odin import-map --effort <slug> (--milestone <name> | --label <name> | --issues <n,n,...>) [--repo <owner/repo>] [--title "<text>"]` bootstraps a new `docs/maps/<effort>.md` from GitHub issues, validates it before writing, returns `uncertain` with nothing written when `gh` is unavailable or zero issues match, returns `broken` when more than 1000 issues match, and refuses to overwrite an existing map (exit 2).

Living Guidance uses one engine (`/odin:annotate`) with two modes configured under `.odin/config.json` `guidance: { mode: "inline" | "shadow", stale_after: 20, root_stale_after: 5 }`. In default `inline` mode, each annotated folder holds `AGENTS.md` plus a 1-line `@AGENTS.md` `CLAUDE.md` shim (and root `AGENTS.md` indexes nested guides); `odin packet` lists `AGENTS.md`, `CLAUDE.md`, and `.odin/guidance/<folder>/architecture.md` while deduplicating exact `@AGENTS.md` shims, and both `odin packet` and `regen-decisions-index.mjs` read and write `## Standing Decisions` in root `AGENTS.md` whenever root `CLAUDE.md` is a shim. Guidance staleness is computed read-only from git (`--no-optional-locks`) with no state file: dirty or untracked guidance reads `uncommitted`, gitignored untracked guidance reads `unknown`, and committed guidance counts folder commits since its last commit (excluding the guide itself and guided subfolders; root counts manifest or top-level structural commits). Staleness surfaces in `odin status`, `odin doctor` (`guidance` check: always `ok` with stale details, or `unknown` only if git fails), and `odin packet`, and never blocks. Opt-in `shadow` mode (`.odin/guidance/<folder>/architecture.md`) activates the PostToolUse injector on `Read|Edit|Write|MultiEdit|NotebookEdit`, injecting unseen guides (4 KB per file, 16 KB per call, skipping `.odin/guidance/` and paths outside the repo, and refusing symlinked `.git`, `.odin`, or guidance folders) deduped per `(session_id, agent_id)` under `<git-common-dir>/odin/guidance-seen/<sha(session_id)>/<sha(agent_id || "main")>/`, reset on compaction and pruned after 7 days (deleting only real 32-hex session directories); when shadow mode is off, the hook exits without spawning git.

## Intent And Brief

Keep one short authoritative brief for the intended outcome, concrete scenarios,
non-goals, constraints, decisions, and verification obligations. A design is an
optional deeper explanation; a plan is an optional scheduling view. Neither is
a second source tree. Implementation bodies live only in repository files.
Use a short signature or consumer example only when it explains a decision.

A new feature uses one folder, `.odin/artifacts/features/<slug>/`:
`intent.md` is the brief (outcome, scenarios, non-goals, constraints, decisions,
verification obligations, `## Deferred Work`), and each executable slice has its
own file, `slices/<NN>-<id>.md` (`01-s1.md`), holding that slice's behaviors, its
`### Test Contract: <id>`, Expected red, write-set (the files it may change),
`## Developer Context` and `## TDD Evidence (implement)`. `design.md` and
`plan.md` there are optional. A flat brief, `.odin/artifacts/designs/<name>.md`,
holds all of this in one file and keeps working exactly as before.

Give behaviors stable IDs. Read `test-contract-authoring.md` in this directory
before authoring their expectations and exact examples.
The human approves intended behavior before production implementation begins.
Expected outcomes come from that agreement, not from the candidate's output.

A contract has one authoritative location. Plans reference its path, section,
behavior IDs, and content hash; reviewers resolve those links before reviewing.
The contract identity is the `content_hash` of the whole document body, as
`validate-artifact.mjs` computes it, plus the hash of every referenced contract
or decision on which the slice depends; a document without `content_hash` is
identified by the sha256 of its bytes. There is no hash per section. A feature
slice's contract identity is its slice file's `content_hash` plus `intent.md`'s.

Approvals go through one command, for flat briefs and feature files alike; nobody
computes hashes or copies approved files by hand. Whoever records an approval runs
`odin approve record <artifact> [--slice <id>]...`:
it validates with `--finalizing`, stamps `content_hash`, and saves the exact file
as the approved copy, `.odin/evidence/<artifact-stem>/approved-<content_hash>.md`
(a feature file uses its feature-relative path instead:
`.odin/evidence/features/<slug>/intent/` or
`.odin/evidence/features/<slug>/slices/<NN>-<id>/`);
the approval names that hash. The latest approved copy of a document governs;
earlier copies stay history. "Latest" is when the copy was recorded: its sidecar
`approved-<content_hash>.json` (commit it with the copy), else the commit that added
the copy, never the file's time, which git does not keep.

Approval records belong only to the session where the human actually answered: a lead or coordinator relays human decisions and never runs `odin approve record` on another agent's behalf. The sidecar records provenance from the latest human answer in that worktree within 15 minutes (option labels and question hashes only, never question or free-text content), or `provenance: null` with `provenance_note` when none is present.

Before asking the developer to approve a later version, run
`odin approve check <artifact>`. Its `data.decision`:
`keep` (exit 0) means the approval holds: the command has re-stamped the
artifact, and nobody is asked. `ask` (exit 1) lists each change in `data.changes`; ask about
the decision in plain words and show those changed lines with the question, so
the developer never approves a summary that differs from the text. Never put a
hash in an approval question. `invalid` (exit 1) lists validation errors in
`data.errors` to fix. A broken call (exit 2) is never a keep.
A later version keeps the approval only when
`git diff --no-index --ignore-cr-at-eol <approved copy> <artifact>`
shows nothing but added lines inside `## Developer Context`,
`## TDD Evidence (implement)` or `## Follow-up`, plus changed `status`,
`last_updated`, `last_updated_by`, `last_updated_note` and `content_hash`
frontmatter lines, and changed `lane` and `lane_reasons` lines that raise the
lane with a `## Developer Context` entry recording the raise, while every
unchanged line stays in its section: this is the append-only check.
Any other change reopens approval. A missing approved copy fails the check; it
never passes by default. Its one owner runs it:
`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/append-only.mjs" <approved copy> <artifact>`.
Exit 0 keeps the approval; exit 1 reopens it and names each offending line;
exit 2, any other exit or an error message is a broken check, never a pass.
An artifact's `content_hash` alone is not proof of code identity or of unchanged
external references. Verify both when resuming or dispatching a reviewer.

Fully detail only the next executable slice. Keep later goals, dependencies,
risks, and the question that unlocks each under `## Deferred Work`, outside
executable Phase headings (in a feature, in `intent.md`; a later slice gets its
slice file when it is refined). Deferred does not mean completed or exempt.
Resolve cross-cutting interfaces and irreversible choices before work relying
on them; local implementation detail can be learned during the slice.

When a plan uses counters, `phase_count` counts executable `## Phase N` headings;
`unresolved_phase_count` counts those without a complete build-approved contract.
These counters do not measure implementation, review, acceptance, or deferred
scope. `ready` means the stated intent passed its document gates, not that every
future goal is executable. A next-slice approval never authorizes deferred work.

When `$ARGUMENTS` names no artifact path, a skill that points here runs `odin status --resolve`, with the slice token when one was given (`odin status --resolve s2`). When `data.resolved` names a feature, say in one line which feature and slice it picked, and use its `slice_file`, else its `intent`; /odin:pr always uses its `intent`, since a PR's design is the feature's `intent.md`. When `data.resolved` is null, show `data.why` and ask for the path; never pick one yourself. The command resolves only when exactly one feature's `intent.md` names the current branch and no reconcile is pending, and a slice token must match exactly one slice file: an exact slice id, else `s<N>` or `<N>` for the `<NN>-` file prefix, never a partial match. It never chooses by file time.

## Workspace And Authority

Keep these three decisions separate and record their exact scope:

- **Build authorization:** permission to implement a specified contract in a
  named workspace, with bounded commands, effects, and continuation scope.
- **Candidate acceptance:** the human accepts the exact reviewed result: each
  slice in the normal lane, the combined result in fast (**Lanes**). Passing
  tests is not this decision.
- **Integration authorization:** explicit permission to integrate a specified
  accepted candidate into a named target. Candidate acceptance alone grants none.

Planning-only requests stay document-only. In particular, an invocation of
`design` or `plan` is not itself permission to write application code. Ask when build
authority is missing; offer to stop with the brief rather than manufacture it.

For candidate work, use the workspace the slice's lane requires (**Lanes**).
Before creating a branch or worktree, inspect repository root, current branch, status including untracked
files, existing worktrees, and the intended integration target. Agree the new
path, branch, and exact starting commit. Verify its parent directory exists and
the destination is unused. A user may explicitly select another workspace;
record that choice and retain the same ownership and review rules.

Uncommitted work is not part of a new worktree's starting commit. Never silently
stash, copy, discard, reset, or commit another person's changes to make setup
work. If the slice requires them, ask for an explicit transfer or checkpoint
decision. Otherwise leave them untouched. Protect unrelated untracked files too.

A worktree is **not a command sandbox**. Git shares repository metadata and refs;
commands retain host filesystem, credential, network, and database access.
Use isolated test data, appropriate ports, and explicitly permitted effects.
Do not run destructive migrations, deploy, or access real services merely because
the code is isolated. A clone does not solve process-level permissions either.
Commit, push, merge, cherry-pick, and cleanup only when explicitly authorized.

Ask via `ask_user_question` before creating a branch or worktree or making a
GitHub write, showing what will be created or sent. The approval hook then
shows a second confirmation for the command itself; that one is enforced, so
never try to avoid it (any bypass would make the hook trust the agent).

## Lanes

Every slice runs in one lane: `fast` or `normal`. An older artifact's
`rigorous` reads as `normal`. `lane.mjs` judges only size and the file kinds a
path names for certain (migrations, CI, containers, env files, manifests, schema
and API-surface files, graph hubs), never words in file names. A slice is fast only when `lane.mjs` says so
and the developer confirms it: state in one sentence what the change touches,
in the same question that approves the fast slice.
A feature's lane
lives in the frontmatter of its discover, research and design artifacts as
`lane:` with `lane_reasons:` (the classifier's reasons as one inline list);
discover estimates it, research confirms it with `lane.mjs --paths`, design
carries it, and each step only raises it. The active-slice brief records a
`Lane:` line when the brief is written: the higher of the feature lane and
`lane.mjs --paths` over the slice's planned files, so a slice never runs below
its feature. Before candidate review, `lane.mjs --range <base>..<candidate>`
re-checks it on the real diff; a re-check only raises the lane. Run the helper
as `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/lane.mjs"`. A missing `Lane:`
line, a missing feature lane, or a broken lane call means `normal`, never
`fast`; a broken call never lowers a recorded lane, and its `lane: broken:`
diagnostic is kept.
A raise is recorded as an appended `## Developer Context` entry (the approved
`Lane:` line stays); the remaining steps follow the raised lane, and steps the
raised lane needed earlier (a linked worktree, intent review) are re-run or
recorded as residual risk by the developer's decision.

Wherever odin says accepted predecessor, fast means the gate-passed
predecessor; the normal lane means the human-accepted one.

| Step | fast | normal |
| --- | --- | --- |
| Workspace | branch in the main working tree | linked worktree |
| Intent review | no | yes |
| slice-verifier | yes | yes |
| Code/coverage reviewer pair | no | yes |
| Per-slice human acceptance | no | yes |
| Deep-review depth | light | full |
| Approach check | no | yes |
| Mechanism options | no | yes |

A fast slice falls back to a linked worktree when the main working tree has
uncommitted changes unrelated to the slice; never stash, move, or commit them.
Run the deterministic checks (tests, types, lint, and CodeScene where available)
before dispatching any candidate-mode review agent. These are the repository's
normal checks, not its deepest pre-push gate; that one runs once, on the final
candidate.
Those checks include the slice preflight on a committed candidate, run from any
folder of the repository (it resolves the contract's paths from the root), with
`--base` the commit the slice started from, even when the slice spans several
commits. For a feature slice:
`odin preflight --slice-file <slice file> --base <base> --candidate <candidate> [--evidence <log>]...`;
its `verdict` is `acceptable`, `uncertain` (some Test lines could not be read:
`data.unchecked`), `changes-required` (exit 1, `data.findings`) or `broken`.
For a feature slice, `odin preflight` also checks whether this slice's diff
alters any test owned by an earlier approved slice (`data.earlier_proofs`): a
deleted, renamed-away, or skipped/commented-out earlier test (`state: "lost"`)
is always `changes-required` and routes to `/odin:revise` (or restoring the
test); a modified earlier test (`state: "touched"`) is `changes-required` until
you record why in `## TDD Evidence (implement)` (or a passed `--evidence` file)
as `- Touches <slice-id>: <file> :: <test> — <reason>` (omit `:: <test>` for a
whole-file test) and run its `rerun` command green. Once acknowledged, it reads
`uncertain` so reviewers and validate can verify the green re-run.
For a flat brief:
`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/slice-preflight.mjs" --artifact <brief> --slice <slice-id> --base <base> --candidate <candidate> [--evidence <log>]...`.
A deep-review fix round is checked the same way: its slice ID is `fix<N>` and its
contract is the `#### Test Contract: fix<N>` that implement writes into the owning
design's `## Developer Context` before the build, so `--artifact` is that design.
For a feature, the owning file is the feature's last slice file; that file then
holds two contracts, so pass `--slice fix<N>` to `odin preflight`.
Findings (exit 1, `changes-required`) are fixed before any reviewer runs (no fix
round is spent), and exit 2 is a broken gate that blocks (`broken`): both stop
before any reviewer is dispatched. A frozen snapshot has no slice commit,
so record `preflight: not run (no slice commit)`, never a pass. Save its output
(the envelope, or the helper's lines) as `<slice-id>-preflight.log` in the
feature's evidence folder; that log joins `evidence_paths`, and its unchecked
tests go to the reviewers as tests nothing deterministic has checked.

A fix round is one review of the candidate followed by its fixes, in any lane.
Intent review gets at most 1 round, counted inside the 2-round cap: a slice
whose intent review needed fixes has one candidate round left before the stop.
That round includes its confirming rerun on the fixed brief, wherever the rerun
happens (design, plan or revise); if the rerun still finds a blocker, stop with
the cap choices below instead of starting another intent round.
Reopening the approach starts a new 2-round cap for the revised contract; the
earlier rounds stay in evidence.
A triage switch to another mechanism (`artifact-review-dispatch.md` section 4) is
owned by the skill that holds the contract: in an intent review, design or plan
reopens the affected commitment and reruns **Mechanism Options** itself (no approved
copy exists yet, so it is not a revise); in a candidate review, it is a revise of the
active slice and counts as reopening the approach, starting the new cap once. A
second switch on the same slice is not started: stop and ask the developer with the
cap choices below.
After 2 fix rounds, stop and ask the developer with `ask_user_question`,
presenting the open findings and the choices: one more fix round, accept the
post-round fixes as residual risk, pause, or reopen the approach (route the
slice to revise with a drafted alternative, keeping all prior evidence); never
start a third round unasked.
When a completed candidate round returns 0 blockers (0 pair `blocker` rows and 0 `slice-verifier` `VIOLATION` entries), triage proposes `deferred` or `residual` for each concern and suggestion (the developer still confirms every row). If the developer opts to fix selected concerns or test gaps anyway, allow at most 1 follow-up pass, counted as the slice's second round (requiring explicit developer approval for one more round if intent review already spent round 1), running deterministic checks and preflight plus only the reviewer(s) affected by the edit (as `artifact-review-dispatch.md` specifies) and recording any un-rerun reviewer's earlier result as residual risk on the prior candidate. Any finding after that pass stops for the developer with the cap choices; never start another round.
Before asking, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/convergence.mjs"`
with one `--round <base>..<candidate>=<blockers>` per reviewed candidate (blocker
rows are the pair's `blocker` rows plus slice-verifier `VIOLATION` entries). On
`convergence: reopen`, offer reopening the approach as the first choice, with one
alternative drafted from the open findings' mechanisms. A `convergence: broken:`
answer is reported with its diagnostic and never treated as `keep`. With a
single reviewed candidate (the intent round used the other), record
`convergence: not run (one candidate round)`: neither keep nor broken, and the
reopen choice is still offered, without the trigger behind it.
The cap never turns unresolved findings or an incomplete inspection into
acceptance. At that stop the developer may accept fixes made after the last round
without a further review; record the unreviewed delta as residual risk.

The chain is implement → deep-review → validate: deep-review runs before validate,
at the depth the table names, so validate certifies the final code once.
Deep-review fixes are separate fix commits, one per fix round, that never amend
a slice commit. Deep-review has its own cap: after 1 fix round with the review
still blocked, stop and ask the developer with `ask_user_question`.

When commits are authorized, each slice ends as exactly one commit on the
feature branch. Without commit authority, the slice ends as one frozen snapshot
(**Candidate Identity**). Observe and log each red and green, but do not commit
intermediate states; an uncommitted red or green state is identified by its
parent commit plus a digest of its complete working-tree patch, untracked files
included, recorded in its log. Commit once the slice is green; review fixes
amend that commit while it is unpushed, which gives a new candidate identity
whose checks and reviews re-run. Never amend a pushed commit: a fix after the
slice commit was pushed is a stop, and the developer decides whether a follow-up
commit is allowed. The commit message carries the red and green evidence summary.

In fast, a slice whose gates pass becomes the predecessor for the next slice
without a human stop, and the developer accepts the combined result once before
integration. In the normal lane, the human accepts each slice.
Every lane still stops for scope or contract changes, findings left after the fix-round cap (2 for slice reviews, 1 for
deep-review), missing authority, and required gates that are missing, failed, broken,
unavailable, pending, or stale (**States And Evidence**).

## Candidate Identity

Each review receives the same packet, containing references rather than copied
source. Reuse this schema in `artifact-review-dispatch.md` and the three agents:

- `mode`: `intent` or `candidate`.
- `workflow_path`: parent-resolved absolute path to this shared workflow in the
  installed plugin. Supply it to every reviewer; an agent prompt does not
  establish its own filesystem location.
- `artifact_path`: authoritative brief/plan, resolved contract hashes, and the
  approved copy path.
- `slice_id`: stable slice ID, or the explicitly scoped brief for intent review.
- `repository_path`: the actual repository/worktree being inspected.
- `base_commit`: exact predecessor commit; retain the original integration
  target and starting SHA separately, not as a moving branch alias.
- `candidate_revision`: immutable commit plus clean candidate state, or a
  frozen snapshot as described below. Omit only in intent mode.
- `patch_path`: the parent's read-only Git evidence, a file holding the actual
  diff from `base_commit` to `candidate_revision` (for a frozen snapshot, its
  complete patch). Required in candidate mode: the one frozen view every reviewer
  shares, even though reviewers can also read Git through their read-only allowlist.
- `requirements`: the acceptance criteria, Behaviors and oracles in scope, as
  section references into `artifact_path` or the upstream FRD.
- `evidence_paths`: observed commands/results and previous acceptance records.
  Include the source revision to which each result belongs. Earlier review
  reports stay out of the packet: each review forms its own view.

For a feature slice, the packet is built, not hand-written (in candidate mode,
only after the deterministic checks and the preflight):
`odin packet --mode <intent|candidate> --slice-file <slice file> [--base <base_commit> --candidate <candidate_revision> --patch <patch_path>] [--evidence <path>]...`
(the bracketed options are candidate mode's). Its `data.rendered`, verbatim, is
the `review_packet`: the bindings above under the same names, the slice contract
and only the intent the slice relies on. Record
`data.packet_bytes` and `data.packet_sha256` with the review evidence. Never pass
an earlier review report as `--evidence`: the command refuses it as broken.
The command has three modes, `build|intent|candidate`: reviewers get `intent` or
`candidate`, and the builder reads `odin packet --mode build --slice-file <slice file>`
before its first edit (the write-set, rules, standing decisions, local checks and
known impact; no evidence yet).
An optional `GLOSSARY.md` at the repository root (the repository's own terms) is
shown in every mode's guardrails, capped at 200 lines or 16384 bytes with a
`glossary truncated` note; use its terms as defined. A `GLOSSARY.md` that is a link
to a missing file, a folder or unreadable makes the packet broken.
A flat brief keeps the field list above.

If commits are authorized, pin a commit SHA and verify candidate files match it.
Otherwise capture a frozen snapshot: base SHA, complete binary-capable patch,
and a sorted manifest of every included path with content digest, mode, symlink
target where relevant, and addition/deletion status. Include staged, unstaged,
and untracked candidate files; record and preserve deliberate exclusions.
Store new-file contents with the snapshot, not only their names. A tracked-only
`git diff`, branch name, or timestamp is not an identity. Never stage changes
just to obtain a snapshot without permission.

Freeze writes while reviewers read. Compare the manifest/commit and contract
hashes before and after review and again before acceptance. A mismatch makes
the review stale, unless the candidate identity is unchanged and both the
reviewed and the current contract version pass the append-only check against
the same approved copy.
If a complete identity cannot be captured or reproduced,
block candidate review rather than report an approximate result as approved.

For a subsequent slice, its base is the exact accepted predecessor (as
**Lanes** defines it per lane). If that
predecessor is an uncommitted snapshot, record its digest in addition to the
underlying `base_commit`, retain the frozen contents, and supply the incremental
diff plus full candidate snapshot. A new worktree cannot inherit those edits by
branch name. Preserve the chain so final validation can inspect the whole change.

## Slice Loop

1. Read current source, applicable guidance, approved intent, and predecessor
   evidence. Select the next bounded slice. Resolve its open behavior questions
   and get Build authorization if not already explicitly recorded for this scope.
2. In the normal lane, run `slice-verifier` in `intent` mode against the
   proposed contract and real predecessors. It checks feasibility, commitments,
   dependencies, base guarantees, and atomicity, not implementation correctness.
   Stabilized briefs also receive the independent reviewer pair through
   `artifact-review-dispatch.md`, in `intent` mode; the coverage reviewer owns
   whether each example catches a wrong implementation and which
   situations the code at the seams can reach that no behavior covers, so an intent review
   that runs slice-verifier runs the pair too. Fast skips intent review (**Lanes**). Reuse a
   still-current intent review; do not repeat it just because the skill changed.
3. Write one failing behavior test through the agreed seam. Run the smallest
   relevant command and observe the contract's Expected red failure. Setup errors,
   unrelated compile failures, or retrospective claims are not red evidence. An
   import of what the slice adds is: in Python an `ImportError`/`AttributeError`
   that names the new symbol; in Vitest or Playwright a spec that cannot load only
   because the module it imports is a file the slice adds (`Cannot find module
   '../src/cart'`), which re-proof reads as `failed-import`. A missing package, a
   syntax error or an unresolved alias is never one.
   If minimal interface scaffolding is necessary, establish it without the behavior
   and rerun until the behavioral failure is observed. Write the smallest real
   implementation to get green, then repeat for the next behavior.
4. Enter a **separate independent review/refactor gate** after green. Capture
   the candidate identity. Run the deterministic checks and the preflight
   (**Lanes**) first; a `changes-required` or `broken` preflight stops here.
   Then build the review packet (**Candidate Identity**) and dispatch
   `slice-verifier` in `candidate` mode in every lane, and the independent code
   and coverage reviewers in `candidate` mode in the normal lane, against actual
   source, tests, and evidence. Keep reviewers read-only. Triage findings per the shared dispatch.
   Refactor only in this separate gate; rerun checks and obtain fresh candidate
   reviews after any source, test, contract, or relevant configuration change;
   a contract change that keeps reviews valid under the append-only check
   (**Candidate Identity**) is not such a change.
   Refactor in small behavior-preserving steps and rerun the relevant tests
   after each; revert a step that breaks them.
5. Run the slice's required automated and manual verification, preserving exact
   command, working directory, result, and inspected revision. Missing manual
   proof remains pending. Apply the availability-based checks below as well as
   repository policy and the approved verification scope; discover actual commands
   rather than inventing them from a script name. Add deep review where required.
6. Present the behavior now demonstrated, differences from agreed expectations,
   remaining uncertainty, findings/resolutions, and exact candidate identity.
   In the normal lane, ask the human to accept, revise, or discard this
   candidate; in fast, keep this report for the combined acceptance
   (**Lanes**). A discard choice is not blanket permission for destructive
   cleanup; preserve other work.
7. After acceptance (normal) or passing gates (fast), make this exact
   candidate the next predecessor. Continue
   only within recorded build authority. Detail the next slice just in time; in
   the normal lane, run **Mechanism Options** (`dimension-sweep-and-checkpoint.md`)
   on it when its trigger fires, before its contract is agreed;
   scope/behavior/permissions or major decision changes need renewed approval.
   Stop on deferred blockers instead of filling them with guesses.

Behavior-changing work requires observed red-green proof. Exemptions apply only
to genuinely non-behavioral changes with reasons, or a separately approved
exception permitted by repository policy. Difficulty writing a test is not an
exemption; rules of the repository being changed take precedence.

### Available Quality Checks

Retain Odin's availability-based checks unless an explicit exception is agreed
and permitted by repository policy. Run available test-quality lint on changed
tests. Use connected CodeScene for changed-file baseline and post-change review;
retain the existing advisory target of at least 9.0 with no new smells unless
project policy or a recorded accepted regression says otherwise; that target
is advisory and does not block on its own. Discover and
run an applicable mutation command for behavior-changing work when available;
verify its actual scope and arguments, not merely its script name. Wholly
non-behavioral work needs no mutation run. Mutation runs once, on the final
candidate after the last review round's fixes or after the developer ends
reviews; a run on an earlier candidate never counts for a later one. In validate, these are read-only
checks: findings go back to implement, never to an automatic source/test edit.
Absent tools remain unavailable; broken invocations retain diagnostics and block
their required check. An optional unavailable tool is not a successful check.

## Integration

Validate the composed candidate against the entire approved scope, not just
the last slice. Check cross-slice interactions and whole-project gates. Report
remaining Deferred Work and manual checks separately from accepted slice count.

Before requesting Integration authorization, resolve the current target SHA,
compare it to the recorded starting target, and inspect the complete candidate
diff. If the target has changed, validate a separately prepared combined result
against that new target before presenting it. Preparing that result also requires
permission; never change the user's target worktree just to test a merge.
Rebases, conflict resolution, or changed dependencies require fresh affected
reviews and whole-result checks. Bind authorization to the accepted candidate,
current target SHA, integration method, and validated result identity.

Immediately before the authorized operation, recheck those identities. After
integration, verify the resulting tree matches the validated result and run the
required integration checks. A failed check means integration failed validation;
report it and request remediation, never silently reset or claim completion.
With no integration authorization, leave the accepted candidate isolated.

## States And Evidence

Keep document readiness, build authority, technical validation, human acceptance,
and integration state separate. A checkmark or `status: ready` grants no authority.

- `passed`: the named check ran on the identified input and passed.
- `failed`: a check ran and identified a defect or unmet criterion.
- `unavailable`: a required capability is absent; state which one.
- `broken`: a crash, timeout, malformed response, or corrupt evidence prevented
  a trustworthy result. Preserve the diagnostic instead of calling it unavailable.
- `pending`: not yet performed. `stale`: its bound inputs changed.

Missing, broken, failed, pending, or stale required gates block readiness or
acceptance at the corresponding boundary. Never convert them into an empty clean
review. Optional absent tools may remain unavailable without blocking; explain
their limited coverage. A waived finding cannot waive a mandatory authority or
proof requirement. User-triaged concerns retain their rationale and residual risk.

Record inspection completion separately from finding disposition. A completed
inspection with findings is not a clean review. After explicit triage, its gate
can clear with accepted nonblocking concerns and recorded residual risk, provided
no mandatory blocker or proof gap remains. Preserve the original findings and
record clearance separately; do not relabel their historical outcome as clean.

Link evidence once from the brief; keep logs/source out of it. Record red then
green at their actual intermediate identities (for an uncommitted state, the
identity **Lanes** defines), and final verification at the
reviewed candidate. Beyond these, only the current candidate's preflight
log and deterministic-check result go to the reviewers; reruns while working are
not logged. Preserve prior results and decisions as history. Later fixes
produce new evidence and reviews; do not rewrite earlier failures into passes.
Validation reports facts and remediation needs without editing implementation.
## odin Problems

When a problem lies in odin itself, not in the project being worked on, draft an
issue for odin's own repository and carry on with the task:
`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/odin-issue.mjs" draft --trigger <broken|rejected-prompt|contradiction|judgment> --component '<skill, helper or hook>' --title '<title>' --what '<what happened>' --repro '<minimal steps in a throwaway repository>' [--diagnostic '<diagnostic text>'] [--command '<the command line that broke>'] [--files '<repo-relative paths>']`.
`--command` and `--files` go only with `broken`: they feed the draft's regression
fixture skeleton, and what they leave out the skeleton marks TODO. A file named by
`ODIN_PRIVATE_TERMS` (one term per line, `#` lines comments) lists more terms to redact; an unreadable
one makes the draft broken.
Single-quote each value: single quotes are literal in Bash and PowerShell, so a
`$` or a backtick in the text never runs; write a single quote inside a value
as `'\''` in Bash or `''` in PowerShell.
Use `broken` for an odin helper's or hook's broken diagnostic, `rejected-prompt`
when the developer rejects an odin approval-hook prompt as a false prompt (no
hook sees a rejection, so record what the session showed), `contradiction` for
two odin rules that cannot both hold, and `judgment` for any other odin problem
you judge real (the draft says agent-judged).
Drafting is local; filing happens only through `/odin:issue`, after the
developer approves the exact text. A draft never carries project code: describe
odin's behavior and a repro outside the
project; the helper also replaces project paths, the branch, the project's
remote and secret-like values with placeholders. A `odin-issue: broken:` answer
is reported, never dropped. Name a new draft in the closing message.
