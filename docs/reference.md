# Odin reference

Everything in the README, in full detail.

<details>
<summary><b>How it works</b>: the five checks, and the programs behind them</summary>

Coding agents make writing code cheap, which means **building the wrong thing, shipping fake-green tests, accumulating quiet architectural rot, and rubber-stamping AI reviews** happen ten times faster too.

Most prompt packs answer that with longer instructions. Odin pairs **21 composable slash workflows, 20 read-only specialist subagents, 34 standalone `odin` CLI commands, and Claude Code lifecycle hooks** to enforce five real checks across the loop:

1. **Alignment before code, not after a 2,000-line diff**
   - `/odin:discover` interviews you one question at a time in your own vocabulary and ends with a teach-back consensus check before a single file is touched.
   - `/odin:research` dispatches parallel read-only tracers to map real `file:line` paths across your repo, and `/odin:explore` compares structurally distinct options before you lock in hard-to-reverse choices.
2. **Design and build in verified vertical slices with real red-green proof**
   - `/odin:design` writes per-slice feature folders (`.odin/artifacts/features/<slug>/`), checks touch-set spread with `odin seam-fit`, surfaces `GLOSSARY.md` terms and past rejected options, and records explicit test contracts rather than implementation dumps.
   - `/odin:implement` executes one slice at a time with `odin preflight` and **`odin reprove-red`**, which rebuilds the base commit in an isolated scratch copy, overlays only the slice's tests, and proves they genuinely fail there and pass on the slice's own commit (including `--repeat 2` flake checks, JS/TS import-red handling, Python editable-install guards, and Windows path canonicalization).
3. **Adversarial, isolated reviews (no self-grading echo chambers)**
   - `/odin:deep-review` and `/odin:architectural-review` spawn mechanically **read-only** specialist reviewers across focused lenses (Quality, Security, Dependencies, Entity Boundaries, Cross-Module Interactions, Code Health, Drift, and LikeC4 conformance) so lenses never anchor on each other's stories.
   - Every candidate finding passes through an adversarial **`claim-verifier`** that checks quotes, lines, and counter-evidence, drops what the code proves wrong, and marks what it could not confirm before triage.
   - Optional human-approved cross-model review (`odin cross`) lets a second model family independently verify findings or scout alternatives through a pre-send-gated packet.
4. **Proof-carrying PRs, visibility, and living guidance**
   - `odin evidence` builds a machine-verified **PR Evidence Card** directly from `reprove-red`, `preflight`, `scan`, risk lane, public-surface diff (`odin surface`), ratchet baselines (`odin ratchet`), and migration checks (`odin migrations`), with optional CI re-verification (`docs/ci-evidence-card.md`).
   - `/odin:wayfinder` and `odin board` render a zero-token HTML or terminal view of active work across worktrees (`odin status --all`, `odin decide`), while `/odin:annotate` maintains folder-level `AGENTS.md` (with `@AGENTS.md` `CLAUDE.md` shims or opt-in shadow injection) with git-based staleness tracking.
   - `/odin:graduate` turns recurring review findings into either repo-owned AST rules in `.odin/rules/` (enforced by `odin ratchet` with shrinking baselines and `--selftest`, zero regex approximations) or expiring Defect Memory lessons in `.odin/lessons/` mirrored into `<important if>` Living Guidance and checked mechanically by `odin lessons check`.
5. **Fail-closed tooling and human authority**
   - **Broken never reads as clean:** Parse errors, missing runners, crashed analyzers, or unreadable reports emit explicit `broken` or `uncertain` JSON envelopes and non-zero exits instead of silently reporting "0 findings."
   - **Enforced guardrails:** Hooks keep reviewers strictly read-only, block secret-file reads, check for secrets and lockfile drift (`odin scan`), and ask for explicit human confirmation before outward actions (`git push`, worktree creation, GitHub writes and cross-model sends). In a repository that uses Odin (it has an `.odin/` folder), they also ask before a new branch and before a commit on a branch you have not approved; elsewhere those stay quiet.

</details>

<details>
<summary><b>More ways to start</b>: setup and example commands</summary>

Odin works with zero config. Run `/odin:init` if you want to choose how `.odin/` is git-ignored (solo `.git/info/exclude` or shared team `.gitignore`), with a dry-run diff preview first:

```text
# Inspect your repo setup and optional tools
/odin:init

# Run a standalone multi-lens review on your current branch
/odin:deep-review

# Run a deep module architecture and anti-slop review
/odin:architectural-review src/billing

# Map an unfamiliar subsystem with cited file:line evidence
/odin:research How does auth middleware interact with background jobs?

# Or run the full loop from a rough idea to a proof-carrying PR
/odin:discover Add rate limiting to the webhook handler
```

</details>

<details>
<summary><b>Every command</b>: the whole workflow in one table</summary>

Every stage is optional and composable:

| Stage | Slash Command | Purpose |
| --- | --- | --- |
| **Setup** | `/odin:init` | Interactive repo onboarding (`odin init`), ignore profile, and `.odin/config.json` setup with diff preview |
| **Discover** | `/odin:discover` | One-question-at-a-time requirements interview with teach-back consensus -> FRD |
| **Research & Explore** | `/odin:research`, `/odin:explore` | Parallel codebase tracing with `file:line` citations; option comparison before irreversible choices |
| **Design & Plan** | `/odin:design`, `/odin:plan` | Per-slice feature folders, `odin seam-fit` checks, explicit test contracts, and slice sequencing |
| **Implement & Revise** | `/odin:implement`, `/odin:revise` | Slice-by-slice TDD execution, `odin preflight`, `odin reprove-red`, independent review, human acceptance |
| **Diagnose** | `/odin:diagnose` | Root-cause debugging for hard bugs, broken or flaky tests and performance regressions: reproduce first, falsify competing hypotheses, then fix a fast-lane change red-to-green or route it on |
| **Review** | `/odin:deep-review`, `/odin:architectural-review` | Parallel read-only lenses (Quality, Security, Dependencies, Entities, Interactions, LikeC4) with adversarial claim verification |
| **Validate & Ship** | `/odin:validate`, `/odin:pr`, `/odin:commit` | Final contract + `reprove-red` audit, secrets scan, PR Evidence Card (with browser compare-URL fallback when `gh` is absent), clean commits |
| **Support** | `/odin:create-handoff`, `/odin:resume-handoff`, `/odin:changelog`, `/odin:issue`, `/odin:wayfinder`, `/odin:annotate`, `/odin:graduate` | Session continuity, release notes, sanitized self-reporting for Odin bugs, effort maps and board, living guidance, and defect graduation |

</details>

<details>
<summary><b>The odin command line</b>: for your terminal and CI</summary>

Odin ships a standalone, zero-dependency CLI (`bin/odin`, plus `bin/odin.cmd` when placed on Windows `PATH`) so you can run the same deterministic checks outside Claude Code or inside CI. Every command emits one strict JSON envelope and supports `--schema`:

- **Setup & hygiene:** `odin init` (`--profile`, `--suite`, `--write`), `odin doctor` (plus `odin doctor --tools`), `odin config` (`schema`, `--out`, `model`), `odin clean` (dry-run by default), `odin preserve` (`--worktree`, `--remove`), `odin status` (`--all`, `--brief`, `--resolve`), `odin stats`
- **Step by step:** `odin next` names the one next step and its reason, and stops with `slices-apart` when the checked-out branch lacks the work of a finished slice; `odin run` (`--worktree`, `--feature`, `--answer-to`, `--answer`, `--answer-file`, `--language`, `--max-steps`, `--dry-run`, `--log`, `--questions`) does those steps from a linked worktree (or up to `run.max_features` features from the main checkout), each skill in a fresh Claude session, and shows what they do and ask in the window you started it in. `--log <file>` adds all of that to a new UTF-8 file too, whose last line is `ODIN-RUN-EXIT <code>` when the run is over (a refused call may leave no file); in PowerShell use it, and never `2>&1 | Tee-Object`, which shows false errors and spoils accented letters. It goes on to the next slice your design names; it never approves, accepts, pushes or opens a pull request. It needs Claude Code 2.1.259 or later; `odin overlap` (`--worktree`) checks which features in linked worktrees may run together
- **While you sleep (experimental, off until you turn it on):** `odin night` (`on`, `--from`, `--until`, `--cross`, `later`, `told`, `off`, `list`, `--clear`, `took`, `choices`) makes Odin's hooks deny what would be asked. Pushes, pull requests and everything else that leaves the computer go on a list for the morning, and so do the questions an agent asks you in a window; `odin night list` shows them. Commits on approved branches go on. A session of `odin run` goes on where it would stop by day: it takes the recommended fix of a finding and the recommended way on, and a product choice only when it can be undone inside its slice. The next slice is built on one that is proven and waits for you, and one contract that you have not approved may be built as a trial, on a branch `trial/<feature>-<slice>`. Nothing is accepted or approved for you. Each choice stands in the question where you say yes, and each product choice has a question of its own in the morning, to keep it or turn it round. With `--cross` those sessions may send to the second model; without it they do not. Claude Code's own permission prompts still wait for you. With `night.offer_from` set, Claude offers the night with your first message after that time. It holds in the repository's worktrees and submodules; a window in a folder outside it, or in the folder of a bare repository, still asks. It ends by itself at 08:00 or at the time you give, after 12 hours at most, and it works only while the computer is awake.
- **Slice verification:** `odin approve` (`check` before the developer is asked, `record` after the yes, both with `--slice` and `--build`; both refuse a contract that repeats a behavior ID, holds a behavior Odin cannot read, or holds none), `odin accept` (`--check`, `--unproven`, `--evidence`; like `odin approve record` it records only your yes to the question that Odin printed for this very slice, at this commit, and else prints it; both checks take several files and print one question for all of them), `odin preflight`, `odin reprove-red` (`--slice-file`, `--link`, `--support`, `--repeat 2`, `-- <cmd>` escape hatch), `odin proof` (`show`), `odin packet`, `odin fix-packet`, `odin glossary`, `odin seam-fit`, `odin decide`
- **PR & quality gates:** `odin scan` (`--range`, `--all`, `--staged`, opt-in `--audit`), `odin evidence` (`--post`, `--reprove`), `odin surface`, `odin ratchet` (`--update`, `--selftest`), `odin lessons` (`check`, `list`), `odin migrations`, `odin facts-sweep` (`--lang python|js`, `--json`, `--out`), `odin queue` (`--short`, `--slots`, `--max-wait`, `--time-limit`, `--label`, `--mutation`, `-- <cmd>`), `odin suite-proof` (`--commit`)
- **Planning & cross-model:** `odin map` (`check`, `plan`, `sync`, `publish`), `odin import-map`, `odin board` (`--stdout`, `--text`, `--open`), `odin cross` (`packet`, `schema`, `run`, `ingest`)

Run `odin --help` to list the commands, `odin <command> --help` for one command's usage, or `odin <command> --schema` to inspect its contract.

</details>

## Settings

All settings live in `.odin/config.json` at the repository root. Odin works with no config file and uses the defaults below. Setting a section or list to `null` counts as leaving it out, and unknown keys are rejected so a typo never passes silently.

**Linked worktrees:** a worktree with its own `.odin/config.json` uses that file only. Without one, the main checkout's settings count there, and Odin says so. Two things stay in the main checkout: `review.cross`, because it allows sending code to another model, and raising a ratchet baseline (`odin ratchet --update` names the folder to run it in). The Evidence Card and `odin migrations` read the config from git, so a config that git ignores does not reach them: they use the defaults.

Running `/odin:init` writes `.odin/config.json` with `"$schema": "./config.schema.json"` and `.odin/config.schema.json` beside it so your editor suggests keys as you type. With the team profile, an existing config that does not point at the schema is left as it is, and no schema file is written. You can also generate the schema yourself with `odin config schema`.

### Common settings

| Key | What it does | Default | Example |
| --- | --- | --- | --- |
| `runners[].match` | Root-relative glob (`*`, `**`, `?` only) picking which test files a `runners` entry applies to. The first matching entry wins. | Auto-detected (`[]`) | `"web/tests/e2e/**"` |
| `runners[].runner` | Test runner for matching files: `vitest`, `playwright`, `pytest`, or `jest`. | Auto-detected | `"playwright"` |
| `runners[].root` | Folder the runner runs from, relative to the repository root (`"."` for the root). | Auto-detected | `"web"` |
| `suite.command` | Full test suite command as a list of words. Only an `odin queue` run of these exact words from the root counts for `odin suite-proof`. It runs without a shell (see below the table). | `null` (none) | `["pnpm", "test"]` |
| `mutation.command` | Mutation test command as a list of words. `odin queue --mutation <base>` runs it from the root on the source files changed since `<base>`: `{files}` repeats its word once per file, `{files:,}` joins the files with commas. With neither, the command runs as written, not scoped. It runs without a shell too. Before validation ends, `odin next` names the production files changed since the last recorded run and the command, as information. It reads what a run judged from its words, so a package script with fixed files is only named, and one started through `-C`, `--filter` or `-w` is not seen. | `null` (none) | `["pnpm", "exec", "stryker", "run", "--mutate", "{files:,}"]` |
| `test_groups[].name` | Name of a group of tests. With groups listed, `odin suite-proof` says which still hold, which must run again and which changed production files no group covers (see below the table). | `[]` (no groups) | `"import in the browser"` |
| `test_groups[].command` | The command that runs the group, as a list of words. Only `odin queue` runs of these exact words count. It runs without a shell. | Required in entry | `["pnpm", "e2e:import"]` |
| `test_groups[].paths` | Root-relative globs (`*`, `**`, `?` only) of the files the tests depend on, their own test files included. | Required in entry | `["src/import/**", "e2e/import/**"]` |
| `test_groups[].root` | Folder the command runs from, relative to the repository root. | `"."` | `"web"` |
| `run.max_features` | How many features `odin run` moves at once from one window (integer `1` to `4`). | `2` | `3` |
| `night.offer_from` | Time of the day (`HH:MM`, the computer's clock, past midnight too) from which Claude offers `odin night` with your next message, until 08:00. | `null` (never offered) | `"23:00"` |
| `night.max_trials` | How many slices a night builds beyond what you approved, one on the other, each on a branch of its own (integer `0` to `9`). `0` builds none. | `3` | `1` |
| `night.stop_at_week_percent` | From which percent of the week's Claude usage a night starts nothing new (integer `1` to `100`). A session at work may finish. | Off (`null`) | `80` |
| `night.command_minutes` | How many minutes a command that `odin queue` runs in the night may take, when the call has no `--time-limit` (integer `1` to `720`). The wait in the line does not count. | `120` | `300` |
| `run.weekly_limit.steps[].from` | Percent of the week's Claude usage from which a step counts (integer `1` to `100`). An empty `steps` list never lowers the number of features. | `90` | `80` |
| `run.weekly_limit.steps[].max_features` | How many features `odin run` moves at once from there on (integer `0` to `4`). `0` starts nothing new. Of the steps that are reached, the lowest number counts; it never raises `run.max_features`. | `2` | `1` |
| `run.weekly_limit.ignore_if_reset_within_hours` | No step counts when the week resets within this many hours (integer `0` to `168`). | `12` | `24` |
| `review.cross.driver` | Turns on opt-in headless cross-model review (`odin cross run`): `auto` or `agy`. Required when `review.cross` is set. | Off (`review.cross` is `null`) | `"auto"` |
| `review.cross.model` | Optional model name passed to the cross-model driver. | Driver default | `"gpt-5"` |
| `review.cross.effort` | Optional reasoning effort for the cross-model driver: `low`, `medium`, `high`, `xhigh`, or `max`. | Driver default | `"high"` |
| `models.mechanism_scout` | Model that `odin:mechanism-scout`, the agent that looks for other mechanisms before a design is settled, is started with: `sonnet`, `opus`, `haiku`, or `fable`. `odin packet --mode scout` and `odin config model mechanism_scout` name it, and Claude passes it when it starts the agent. A stronger model costs more tokens. Leave the key out for the agent's own model. | Not set (the agent's own, `opus`) | `"fable"` |
| `guidance.mode` | How folder-level `AGENTS.md` guidance reaches Claude: `inline` (loaded via `CLAUDE.md` shims) or `shadow` (injected by hook when files are touched). | `"inline"` | `"shadow"` |
| `maturity` | How strict advisory checks and `odin migrations` are: `prototype`, `standard`, or `production`. Never relaxes safety gates. | `"standard"` | `"production"` |

`suite.command` and `mutation.command` start one program, without a shell. A command that joins steps or redirects output (`&&`, `||`, `;`, `|`, `>`) is refused, because only its first part would run: put the steps in one script and name that script, like `["npm", "run", "check"]`. `odin init`, `odin doctor`, `odin queue` and `odin suite-proof` name such a command, and `odin init --suite "<command>" --write` replaces a saved suite command. `$VAR` and backticks are refused only when typed without quotes in `odin init --suite`; in the config file they are plain text and are never expanded. In `--suite`, write a Windows path with `/` or in single quotes.

`test_groups` saves you from repeating slow tests whose code did not change, and shows early which ones a change calls for. A group holds when its last run on the same files passed. It must run again when one of its `paths` changed, and also when a dependency file, a tool's settings or test support that no group names changed, since those may change any test. The list is only as good as its paths, so it informs and decides nothing: no gate reads it, and the whole suite still runs once at the end.

pytest runs its tests one after another unless pytest-xdist is installed and `-n` asks for more processes. When `suite.command` runs pytest without them, `odin doctor` adds a note with the install command and the command to use, like `["pytest", "-n", "auto"]`. Tests that share files, a port or a database can fail when they run at once, so run the suite both ways and compare the results before you save it. The note never changes doctor's verdict.

```json
{
	"$schema": "./config.schema.json",
	"version": 1,
	"runners": [
		{ "match": "web/tests/e2e/**", "runner": "playwright", "root": "web" }
	],
	"suite": { "command": ["pnpm", "test"] },
	"mutation": { "command": ["pnpm", "exec", "stryker", "run", "--mutate", "{files:,}"] },
	"run": {
		"max_features": 3,
		"weekly_limit": {
			"steps": [{ "from": 90, "max_features": 2 }],
			"ignore_if_reset_within_hours": 12
		}
	},
	"review": { "cross": { "driver": "auto", "effort": "high" } },
	"guidance": { "mode": "inline" },
	"maturity": "standard"
}
```

### Limits of your computer

`odin queue` looks at free memory and at the processor before a command starts, and waits up to 10 minutes while there is too little of either. These limits belong to the computer, not to a repository, so they are environment variables and not keys of `.odin/config.json`:

- `ODIN_QUEUE_FREE_GB`: memory in GB that must be free before a queued command starts. The default is `3`, or an eighth of the memory on a computer with less than 24 GB. `0` turns this check off.
- `ODIN_QUEUE_MAX_CPU`: percent of the processor that may be in use before a queued command starts (`1` to `100`). The default is `90`. `100` turns this check off. It is not looked at while another queued command runs, or inside a Linux container.

### Advanced

| Key | What it does | Default | Example |
| --- | --- | --- | --- |
| `$schema` | Editor pointer to the JSON Schema file. Ignored by Odin's parser. | Written as `"./config.schema.json"` by `odin init` | `"./config.schema.json"` |
| `version` | Schema version of `.odin/config.json`. Must be `1` when the file exists. | `1` (required) | `1` |
| `guidance.stale_after` | Commits touching a folder after its `AGENTS.md` last changed before it reads as stale (integer `>= 1`). | `20` | `25` |
| `guidance.root_stale_after` | Commits before the root `AGENTS.md` reads as stale (integer `>= 1`). | `5` | `10` |
| `seam_fit.max_areas` | Top-level area count above which `odin seam-fit` asks about a prep refactor (integer `>= 0`). | `3` | `4` |
| `seam_fit.max_modules` | Module count above which `odin seam-fit` asks about a prep refactor (integer `>= 0`). | `6` | `8` |
| `seam_fit.max_layers` | Layer count above which `odin seam-fit` asks about a prep refactor (integer `>= 0`). | `2` | `3` |
| `secrets.allow[].path` | Root-relative glob for an accepted `odin scan` finding. | `[]` | `"tests/fixtures/key.pem"` |
| `secrets.allow[].rule_id` | Built-in `odin scan` rule id accepted for that path (`unreadable` and `too-large` can never be allowed). | Required in entry | `"private-key"` |
| `secrets.allow[].reason` | Non-empty reason explaining why the accepted `odin scan` finding is safe. | Required in entry | `"Synthetic test fixture"` |
| `secrets.read_allow[].path` | Root-relative glob letting Claude read a file past the secret-read guard. | `[]` | `".env.example"` |
| `secrets.read_allow[].reason` | Non-empty reason explaining why reading the path is safe. | Required in entry | `"Template with placeholder values"` |
| `reprove.shadow` | Changes nothing any more: `odin reprove-red` always checks that a slice's tests fail on the base and pass on its commit. Still read, so an older config is no error; it can be removed. | `null` | `"two-sided"` |
| `architecture.postgres_stats_env` | Name of an environment variable (uppercase letters, digits, `_`, never a URL) holding a Postgres URL for `/odin:architectural-review` runtime DB evidence. | `null` (off) | `"DATABASE_URL"` |
| `facts.shadow` | When `true`, reads the tests of a slice a second way and logs every difference to `<git-common-dir>/odin/facts-shadow.jsonl`: the old text scanner beside the parsers that decide, Python's own `ast` and ast-grep for JS/TS. Results never change. | `false` | `true` |
| `facts.python` | Path from the repository root to the Python interpreter for the Python facts adapter. | Auto-detected | `".venv/bin/python"` |
| `facts.astGrep` | Path from the repository root to the ast-grep (0.23.1 or newer) that reads JS/TS tests. It must lie outside the repository and all its worktrees. | `ast-grep`, then `sg`, on PATH | `"../tools/ast-grep"` |
| `ratchets[].id` | Short unique name (letters, digits, `.`, `_`, `-`, max 64 chars, case-insensitively unique) for an `odin ratchet` entry. | `[]` | `"todo-count"` |
| `ratchets[].pattern` | Literal text or `re:<regex>` counted in matching files for a pattern ratchet. Cannot be combined with `rule`. | Required in pattern entry | `"TODO"` |
| `ratchets[].rule` | Path to a `.yml` or `.yaml` ast-grep rule under `.odin/rules/` (outside `.odin/rules/tests/`, max 15 rule entries). Cannot be combined with `pattern`. | Required in rule entry | `".odin/rules/no-eval.yml"` |
| `ratchets[].paths` | Non-empty list of root-relative globs checked by the ratchet. Required for pattern entries; optional for rule entries. | `["**"]` for rule entries | `["src/**"]` |
| `ratchets[].direction` | Direction the ratchet count is allowed to move: `"down"` only. | `"down"` | `"down"` |

<details>
<summary><b>Requirements and optional tools</b></summary>

Odin ships with **zero npm runtime dependencies** (verified on Windows, Ubuntu, and macOS via `pnpm smoke:copied`):

| Tool | Required? | What It Enables |
| --- | --- | --- |
| **Claude Code** | Required | Host runtime for `/odin:*` skills, subagents, and lifecycle hooks (`odin run` needs 2.1.259 or newer) |
| **Node.js 24+** | Required | Runs `bin/odin`, hooks, and deterministic helpers (`bin/odin` checks Node version cleanly and respects `ODIN_NODE_BIN`) |
| **Git** | Required | Scratch-copy `reprove-red`, diff scoping, branch approvals, multi-worktree status, local cycle logs |
| **GitHub CLI (`gh`)** | Optional | Opening PRs (`/odin:pr`), syncing Wayfinder maps, posting Evidence Cards, filing `/odin:issue` drafts (`/odin:pr` falls back cleanly to a git push + compare URL when `gh` is absent) |
| **ast-grep 0.23.1+** | Required for JS/TS tests | Decides where a JavaScript or TypeScript test is, whether it exists and how it is skipped, in `odin preflight` and the checks of earlier proofs, pins and renames. Without it a slice with such tests stops as a broken setup and names the install command (`npm i @ast-grep/cli -g`, or `brew install ast-grep` on macOS); `odin doctor` and `odin init` say so before. An ast-grep inside the repository, such as a dev dependency in `node_modules`, never runs: anyone who changes the code could change it. Projects with no JS/TS tests do not need it; it also runs `.odin/rules/` ratchets and faster structural search |
| **ripgrep (`rg`)**, **`opengrep`**, **`jscpd`**, **`likec4`**, **`osv-scanner`** | Optional | Faster structural search, taint/pattern checks, duplicate-fence detection, architecture conformance, and opt-in vulnerability audits (probed by `odin doctor --tools`; absent tools report honestly and never pass silently) |
| **Project test & quality tools** (`vitest`, `jest`, `playwright`, `pytest`, `biome`, `dependency-cruiser`, `knip`, `stryker`, etc.) | Project-dependent | Run by preflight, `reprove-red`, and review gates when present in your repo. Native presets cover Vitest, Jest, Playwright, and pytest; other stacks (Go, Rust, Bun, `node --test`) work via `-- <cmd>` or `.odin/config.json` `runners` |

`odin init` lists the optional tools that would help your repository and are missing, at most five, each with what it adds and its install command. It installs nothing: `/odin:init` asks which ones you want and runs only those. `odin doctor` also finds a project tool that is installed in a subfolder, such as `web/`, and names the folder.

</details>

<details>
<summary><b>Trust, privacy and what runs on your machine</b>: every hook and every file it writes</summary>

Because Odin installs lifecycle hooks in Claude Code, here is everything it runs and writes:

- **Local by default:** Odin has no backend, no analytics, and no remote telemetry endpoints. Outbound actions are strictly opt-in and human-confirmed (`odin cross run`, `odin map publish --apply`, `odin evidence --post`, and `/odin:pr`). Before `/odin:pr` sends a pull request, its body and title are checked for secrets, private terms, home folders and the folders of this repository on your computer; you decide when a line is meant.
- **Local state written:**
  - `.odin/` in your repository (artifacts, config, decisions, evidence, guidance, ratchet rules, and Defect Memory lessons). Odin does not commit it; `/odin:init` lets you choose solo-only `.git/info/exclude` or shared team `.gitignore`.
  - Outside `.odin/`, only when you run the command: `docs/maps/<effort>.md` (the map of `/odin:wayfinder`), and `AGENTS.md` with a one-line `CLAUDE.md` beside it at the root and in each folder you confirm (the guides of `/odin:annotate`).
  - `<git-common-dir>/odin/` (local cycle timing shards under `cycles/`, the proof record under `proof/`, the runs of `odin queue` in `suite/runs.jsonl`, the copies `odin preserve` makes under `preserved/`, diffs for review packets under `patches/`, open-question markers under `asks/`, the list and the choices of `odin night` under `night/`, with the choices that a reviewer named as open in a contract, what `odin run` started and the questions it asked under `run/`, with the prompt and the output of a session only until its turn ended, the newest answer to each overlap question under `overlap-answers/` (label and time only), the questions for approvals and acceptances that Odin printed under `questions/` pruned after 14 days, with the text of the contract each covers, your answers to them and each `Request changes` under `answers/` pruned after 2 days (labels and hashes, never typed words), the whole list of missing proofs behind a shortened question of `odin accept --unproven` under `unproven/`, prompt byte counts without prompt text, opt-in shadow guidance seen-marks under `guidance-seen/` pruned after 7 days, the review record under `proof/reviews/` (hashes, fixed words and counts, never a finding), pending `/odin:issue` drafts, and the opt-in facts shadow log `facts-shadow.jsonl`; never committed).
  - `~/.odin-queue/<host>/` in your home folder: the turns of `odin queue`, and an empty file that says you have seen the introduction of `odin night`.
- **Hooks (`hooks/hooks.json`):**
  - `SessionStart`: timestamp and git context, a Node 24+ check, a warning if another plugin with the same hooks is enabled, session state and pending handoff restore, opt-in shadow guidance seen-mark reset after compaction, and pending `/odin:issue` drafts.
  - `PreToolUse`: read-only rules for Odin's reviewer subagents, denial of secret-file reads, explicit confirmation before outward actions (`git push`, worktree creation, GitHub writes including `odin map publish --apply` and `odin evidence --post`, cross-model sends with `odin cross run`, commands that print a saved credential, `git -c` settings outside a small safe set, `git config` writes, writes into a git folder or to the settings of Claude Code or Git, computed `odin` subcommands, and `xargs odin`, plus, only in a repository with an `.odin/` folder or a worktree of one, branch creation and commits on a branch you have not approved), and local cycle timing. While `odin night` is on, what would be asked is denied, and so are an agent's question panels.
  - `UserPromptSubmit`: the offer of `odin night`, silent until you set `night.offer_from`.
  - `PostToolUse`, `SubagentStart` / `SubagentStop`, `UserPromptExpansion`: artifact validation (after a shell command that writes a Markdown file under `.odin/artifacts/`, only a note that validation was skipped), duplicated-fence and citation checks, subagent output checks, the result line of each slice reviewer kept in the review record (a blocker told only in prose, under a line that counts none, is not seen), approved-branch recording, opt-in shadow guidance injection (inactive unless `.odin/config.json` enables shadow mode), and local cycle timing.
  - `PermissionRequest`: auto-approves reads for Odin's read-only subagents. `PreCompact`: saves session state and resets shadow guidance seen-marks before compaction. `Stop`, `SubagentStop` and `SessionEnd` (after `/clear` only): forgets the questions of the session or subagent that stopped, which no longer wait for an answer.
- **Outward writes & bug reports:** Nothing is pushed or posted to GitHub without your explicit confirmation. `/odin:issue` scrubs project paths, remotes, branch names, emails, secret-like strings, and any terms listed in `ODIN_PRIVATE_TERMS` before showing you the exact draft text.

See [SECURITY.md](../SECURITY.md) for the full threat model and vulnerability reporting instructions.

</details>

<details>
<summary><b>Reviewer models</b>: how to change them</summary>

Odin's specialist subagents declare Claude Code **model tier aliases** (never hardcoded full model IDs) as a quality floor so verification-critical roles (such as `claim-verifier`, `artifact-code-reviewer`, and `artifact-coverage-reviewer`) do not silently degrade.

To override subagent model routing globally in Claude Code (for example to force a specific tier or test a newer model), set `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` in your environment. Cross-model review (`odin cross`) is always opt-in and off by default.

</details>

<details>
<summary><b>Contributing</b></summary>

```bash
pnpm install
pnpm check              # Biome lint, TypeScript 7 typecheck, depcruise, knip, Vitest
pnpm test:local         # Full Vitest run with 3x timeouts (for busy Windows machines)
pnpm test:rerun-failed  # Re-run only the test files that failed in the last full run
pnpm check:linux        # Run `pnpm check` on Linux via WSL (from a Windows checkout)
pnpm smoke:copied       # Copies tracked files without node_modules and verifies hooks + helpers
```

All checks target Windows, Ubuntu, and macOS (and run in GitHub Actions CI).

</details>
