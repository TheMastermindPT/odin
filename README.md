<img src="./docs/assets/hero.webp" width="100%" alt="A black bird on a snowy branch, beak wide open. Make your agent prove its work. Odin, a free plugin for Claude Code.">

# Odin

**Commands take a change from idea to pull request, hooks stop what shouldn't happen, and ordinary programs check the tests.**

[See it in motion](https://useodin.pages.dev) · [Install](#install) · [One change, start to finish](#one-change-start-to-finish) · [Where it is weak](#where-it-is-weak) · [Reference](#reference)

## Install

Run these in Claude Code, one at a time:

```text
/plugin marketplace add TheMastermindPT/odin
```

```text
/plugin install odin@odin
```

Then restart Claude Code. You need [Node.js 24 or newer](https://nodejs.org) and Git. Odin works on Windows, macOS and Linux.

**New to it?** Type `/odin:deep-review` on the branch you are on. It reads what your branch adds and writes you a report.

## You have been here before

| What went wrong | What Odin does about it |
| --- | --- |
| It built the wrong thing | Interviews you first, one question at a time, then repeats the idea back so you can correct it |
| The tests pass, but they test nothing | Runs each new test on your **old** code. If it passes there too, it proves nothing |
| It reviewed its own work, and loved it | Sends separate reviewers, then checks their claims against the code |
| The next chat forgot everything | Saves what you decide in your project, with the reason, so a new chat can pick it up |
| It pushed before you were ready | Asks before your agent pushes or writes to GitHub |

## Try to break the rules

<picture>
  <source media="(max-width: 600px)" srcset="./docs/assets/rules-phone.webp">
  <img src="./docs/assets/rules.webp" width="100%" alt="Two black birds in the snow at dusk, next to an example session. A reviewer is told to fix a bug itself. It tries to edit src/checkout.ts. The Odin hook answers that this agent is read-only and must not modify files. Verdict: Blocked.">
</picture>

Hooks are small programs that run before your agent acts. They don't depend on the agent remembering a rule.

- **A reviewer tries to edit your code:** blocked. Reviewers can read your code and change none of it.
- **The agent tries to read your secrets:** blocked, unless you allow a file yourself.
- **The agent tries to push:** it asks you first.

## One change, start to finish

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="./docs/assets/walk-still.webp">
  <source media="(max-width: 600px)" srcset="./docs/assets/walk-phone.webp">
  <img src="./docs/assets/walk.webp" width="100%" alt="A raven hops through six steps in the snow while the moon fills: Discover, Research, Design, Implement, Review, Pull request. Each step shows an example of what it leaves behind. The same steps are listed below.">
</picture>

Each stage is its own command. It saves its result in your project, stops, and gives you the next command. Nothing moves on without you.

1. **`/odin:discover`** asks what you want and agrees it with you.
2. **`/odin:research`** reads how your code works today and comes back with exact files and lines.
3. **`/odin:design`** cuts the change into small pieces and says what must be true when each one is done.
4. **`/odin:implement`** builds one piece, proves it, and waits. You accept it or send it back, and Odin records which commit you accepted.
5. **`/odin:deep-review`** has separate reviewers look for bugs, security problems and risky dependencies.
6. **`/odin:validate`**, then **`/odin:pr`**, check the result against what you agreed and open the pull request once you approve its text. Odin never merges.

Small changes stay small. When you agree that one is, Odin asks at most three questions about the idea and skips the design stage.

## A passing test can still prove nothing

<picture>
  <source media="(max-width: 600px)" srcset="./docs/assets/proof-phone.webp">
  <img src="./docs/assets/proof.webp" width="100%" alt="Two black birds on a branch, one bending down to look at two example results. An empty test passes on the old code and with the change: it proves nothing. A real test fails on the old code, as it should, and passes with the change: proven.">
</picture>

Odin puts your old code in a scratch copy and runs the new test there first. It has to fail, because the work isn't done yet. An ordinary program gives the verdict, not your agent.

## Pick what you need

You don't have to take on the whole way of working. Start with one command.

<details>
<summary><b>Start something new</b></summary>

- `/odin:discover` agrees the idea with you, one question at a time
- `/odin:research` shows how your code works today, with exact lines
- `/odin:explore` compares ways to build it before you choose
- `/odin:design` cuts it into small pieces you can check
- `/odin:plan` puts those pieces in order, when you need it

</details>

<details>
<summary><b>Build it and prove it</b></summary>

- `/odin:implement` builds one piece, proves it, and waits for your yes
- `/odin:revise` changes an approved plan and keeps the proof you already have
- `/odin:validate` checks the result against what you agreed
- `/odin:pr` opens the pull request with its proof
- `/odin:commit` groups your changes into clear commits

</details>

<details>
<summary><b>Find out what's wrong</b></summary>

- `/odin:diagnose` finds the real cause of a hard bug before fixing it
- `/odin:deep-review` reviews a branch. With `--pr <number>` it also checks what CodeRabbit and Greptile said on a pull request
- `/odin:architectural-review` checks the health of a whole part of your code

</details>

<details>
<summary><b>Keep what you learned</b></summary>

- `/odin:annotate` writes short guides that help agents in each folder
- `/odin:graduate` turns a mistake that keeps coming back into an automatic check, or a lesson that expires
- `/odin:create-handoff` and `/odin:resume-handoff` carry the work over to a new chat
- `/odin:changelog` writes the changelog from your commits

</details>

<details>
<summary><b>See all your work</b></summary>

- `/odin:wayfinder` maps a big effort and what is left of it
- `odin board` shows your map and every worktree on one page
- `odin status --all` shows what each worktree is working on and who moves next

</details>

## Why I built it

<img src="./docs/assets/why.webp" width="100%" alt="A black bird standing on the edge of a letter. It says: I wanted one system I could trust to build a project from start to finish.">

Over the years I've used AI, I've seen the models get better, but some of the same problems stayed. They are great at one-shots. Work that is planned and built over months is another beast. The model would forget what we had built, or start drifting. The same code got written twice. The documentation drifted too.

I tried a bunch of skills. Many felt slow and bloated. Some I enjoyed, so I started making small adaptations, and by the end I had built Odin.

Parts of it come from [rpiv-mono](https://github.com/juicesharp/rpiv-mono) by juicesharp and from [Matt Pocock's skills](https://github.com/mattpocock/skills). Both are credited in [NOTICE](./NOTICE).

## Where it is weak

- **It is young (v0.3.0).** If something breaks or confuses you, [open an issue](https://github.com/TheMastermindPT/odin/issues).
- **It is slower than just asking for the code**, and its reviews use extra tokens.
- **It lowers these problems, it doesn't remove them.** You still have to read what it shows you.

## Your work stays yours

Odin has no server, no analytics and no telemetry. Odin asks before your agent pushes or writes to GitHub. One optional command can send code to a second AI model. It is off by default and asks you first.

## Reference

Everything above, in full detail.

<details>
<summary><b>How it works</b>: the five checks, and the programs behind them</summary>

Coding agents make writing code cheap, which means **building the wrong thing, shipping fake-green tests, accumulating quiet architectural rot, and rubber-stamping AI reviews** happen ten times faster too.

Most prompt packs answer that with longer instructions. Odin pairs **21 composable slash workflows, 20 read-only specialist subagents, 30 standalone `odin` CLI commands, and Claude Code lifecycle hooks** to enforce five real checks across the loop:

1. **Alignment before code, not after a 2,000-line diff**
   - `/odin:discover` interviews you one question at a time in your own vocabulary and ends with a teach-back consensus check before a single file is touched.
   - `/odin:research` dispatches parallel read-only tracers to map real `file:line` paths across your repo, and `/odin:explore` compares structurally distinct options before you lock in hard-to-reverse choices.
2. **Design and build in verified vertical slices with real red-green proof**
   - `/odin:design` writes per-slice feature folders (`.odin/artifacts/features/<slug>/`), checks touch-set spread with `odin seam-fit`, surfaces `GLOSSARY.md` terms and past rejected options, and records explicit test contracts rather than implementation dumps.
   - `/odin:implement` executes one slice at a time with `odin preflight` and **`odin reprove-red`**, which rebuilds the base commit in an isolated scratch copy, overlays only the slice's tests, and proves they genuinely fail before your fix makes them pass (including `--repeat 2` flake checks, JS/TS import-red handling, Python editable-install guards, and Windows path canonicalization).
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

- **Setup & hygiene:** `odin init`, `odin doctor` (plus `odin doctor --tools`), `odin config --schema`, `odin clean` (dry-run by default), `odin preserve` (`--worktree`, `--remove`), `odin status` (`--all`, `--brief`, `--resolve`), `odin stats`
- **Step by step:** `odin next` names the one next step and its reason; `odin run` (`--feature`, `--answer`, `--max-steps`, `--dry-run`) does those steps from a linked worktree, each skill in a fresh Claude session, and shows what they do and ask in the window you started it in. It goes on to the next slice your design names; it never approves, accepts, pushes or opens a pull request. It needs Claude Code 2.1.259 or later
- **Slice verification:** `odin approve`, `odin accept`, `odin preflight`, `odin reprove-red` (`--repeat 2`, `-- <cmd>` escape hatch), `odin proof` (`show`), `odin packet`, `odin fix-packet`, `odin glossary`, `odin seam-fit`, `odin decide`
- **PR & quality gates:** `odin scan` (`--range`, `--all`, `--staged`, opt-in `--audit`), `odin evidence` (`--post`, `--reprove`), `odin surface`, `odin ratchet` (`--update`, `--selftest`), `odin lessons` (`check`, `list`), `odin migrations`, `odin facts-sweep` (`--json`, `--out`)
- **Planning & cross-model:** `odin map`, `odin import-map`, `odin board` (`--stdout`, `--text`, `--open`), `odin cross` (`packet`, `schema`, `run`, `ingest`)

Run `odin --help` to list the commands, `odin <command> --help` for one command's usage, or `odin <command> --schema` to inspect its contract.

</details>

<details>
<summary><b>Requirements and optional tools</b></summary>

Odin ships with **zero npm runtime dependencies** (verified on Windows, Ubuntu, and macOS via `pnpm smoke:copied`):

| Tool | Required? | What It Enables |
| --- | --- | --- |
| **Claude Code** | Required | Host runtime for `/odin:*` skills, subagents, and lifecycle hooks |
| **Node.js 24+** | Required | Runs `bin/odin`, hooks, and deterministic helpers (`bin/odin` checks Node version cleanly and respects `ODIN_NODE_BIN`) |
| **Git** | Required | Scratch-copy `reprove-red`, diff scoping, branch approvals, multi-worktree status, local cycle logs |
| **GitHub CLI (`gh`)** | Optional | Opening PRs (`/odin:pr`), syncing Wayfinder maps, posting Evidence Cards, filing `/odin:issue` drafts (`/odin:pr` falls back cleanly to a git push + compare URL when `gh` is absent) |
| **ripgrep (`rg`)**, **`ast-grep`**, **`opengrep`**, **`jscpd`**, **`likec4`**, **`osv-scanner`** | Optional | Faster structural search, taint/pattern checks, duplicate-fence detection, architecture conformance, and opt-in vulnerability audits (probed by `odin doctor --tools`; absent tools report honestly and never pass silently) |
| **Project test & quality tools** (`vitest`, `jest`, `playwright`, `pytest`, `biome`, `dependency-cruiser`, `knip`, `stryker`, etc.) | Project-dependent | Run by preflight, `reprove-red`, and review gates when present in your repo. Native presets cover Vitest, Jest, Playwright, and pytest; other stacks (Go, Rust, Bun, `node --test`) work via `-- <cmd>` or `.odin/config.json` `runners` |

</details>

<details>
<summary><b>Trust, privacy and what runs on your machine</b>: every hook and every file it writes</summary>

Because Odin installs lifecycle hooks in Claude Code, here is everything it runs and writes:

- **Local by default:** Odin has no backend, no analytics, and no remote telemetry endpoints. Outbound actions are strictly opt-in and human-confirmed (`odin cross run`, `odin map publish --apply`, `odin evidence --post`, and `/odin:pr`).
- **Local state written:**
  - `.odin/` in your repository (artifacts, config, decisions, evidence, guidance, ratchet rules, and Defect Memory lessons). Odin does not commit it; `/odin:init` lets you choose solo-only `.git/info/exclude` or shared team `.gitignore`.
  - `<git-common-dir>/odin/` (local cycle timing shards under `cycles/`, what `odin run` started and the questions it asked under `run/`, with the prompt and the output of a session only until its turn ended, prompt byte counts without prompt text, opt-in shadow guidance seen-marks under `guidance-seen/` pruned after 7 days, pending `/odin:issue` drafts, and the opt-in Python facts shadow log `facts-shadow.jsonl`; never committed).
- **Hooks (`hooks/hooks.json`):**
  - `SessionStart`: timestamp and git context, a Node 24+ check, a warning if another plugin with the same hooks is enabled, session state and pending handoff restore, opt-in shadow guidance seen-mark reset after compaction, and pending `/odin:issue` drafts.
  - `PreToolUse`: read-only rules for Odin's reviewer subagents, denial of secret-file reads, explicit confirmation before outward actions (`git push`, worktree creation, GitHub writes including `odin map publish --apply` and `odin evidence --post`, cross-model sends with `odin cross run`, computed `odin` subcommands, and `xargs odin`, plus, only in a repository with an `.odin/` folder or a worktree of one, branch creation and commits on a branch you have not approved), and local cycle timing.
  - `PostToolUse`, `SubagentStart` / `SubagentStop`, `UserPromptExpansion`: artifact validation, duplicated-fence and citation checks, subagent output checks, approved-branch recording, opt-in shadow guidance injection (inactive unless `.odin/config.json` enables shadow mode), and local cycle timing.
  - `PermissionRequest`: auto-approves reads for Odin's read-only subagents. `PreCompact`: saves session state and resets shadow guidance seen-marks before compaction. `Stop`, `SubagentStop` and `SessionEnd` (after `/clear` only): forgets the questions of the session or subagent that stopped, which no longer wait for an answer.
- **Outward writes & bug reports:** Nothing is pushed or posted to GitHub without your explicit confirmation. `/odin:issue` scrubs project paths, remotes, branch names, emails, secret-like strings, and any terms listed in `ODIN_PRIVATE_TERMS` before showing you the exact draft text.

See [SECURITY.md](./SECURITY.md) for the full threat model and vulnerability reporting instructions.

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

---

<img src="./docs/assets/morning.webp" width="100%" alt="A black bird on a branch of white blossom. By morning, it's yours to merge.">

[MIT License](./LICENSE) · [Changelog](./CHANGELOG.md) · [Security](./SECURITY.md) · [Third-party credits](./NOTICE)

<sub>Birds by Ohara Koson (1877 to 1945), from prints in the public domain. Example sessions are invented and use the formats Odin prints.</sub>
