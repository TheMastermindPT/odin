# Odin

![Two black birds flying past a full moon. Make your agent prove its work.](./docs/assets/odin.jpg)

**Odin is a free plugin for Claude Code. It gives your agent a way of working: ask first, build in small pieces, prove each one, then get it reviewed.**

See how it works at **[useodin.pages.dev](https://useodin.pages.dev)**.

```text
/plugin marketplace add TheMastermindPT/odin
/plugin install odin@odin
```

Run the two lines one at a time in Claude Code, then restart it. You need [Node.js 24 or newer](https://nodejs.org) and Git. Works on Windows, macOS and Linux.

## What it helps with

| You have seen this | What Odin does |
| --- | --- |
| The agent built the wrong thing | Interviews you first, one question at a time, then repeats the idea back so you can correct it |
| The tests pass, but they test nothing | Runs each new test on your **old** code first. If it passes there too, it proves nothing |
| The agent reviewed its own work and loved it | Sends separate reviewers that can read your code but not change it, then checks their claims against the code |
| It pushed before you were ready | Asks before your agent pushes or writes to GitHub |

The test verdicts come from an ordinary program, not from the agent.

## Try it on the branch you are on

You do not have to take on the whole way of working. Start with one command:

```text
/odin:deep-review
```

It reads what your branch adds and writes you a report.

## One change, start to finish

Each stage is its own command. It writes its result into your project, stops, and gives you the next command. Nothing moves on without you.

1. **`/odin:discover`** asks what you want and agrees it with you.
2. **`/odin:research`** reads how your code works today and comes back with exact files and lines.
3. **`/odin:design`** cuts the change into small pieces and says what must be true when each one is done.
4. **`/odin:implement`** builds one piece, proves it, and waits for you to accept it or send it back.
5. **`/odin:deep-review`** has separate reviewers look for bugs, security problems and risky dependencies.
6. **`/odin:validate`**, then **`/odin:pr`**, check the result against what you agreed and open the pull request once you approve its text. Odin never merges.

Small changes stay small: when you agree that one is, Odin asks at most three questions about the idea and skips the design stage.

Odin is young (v0.2.0). If something breaks or confuses you, [open an issue](https://github.com/TheMastermindPT/odin/issues).

---

The rest of this page is the detailed reference.

## How it works, in detail

Coding agents make writing code cheap, which means **building the wrong thing, shipping fake-green tests, accumulating quiet architectural rot, and rubber-stamping AI reviews** happen ten times faster too.

Most prompt packs answer that with longer instructions. Odin pairs **21 composable slash workflows, 20 read-only specialist subagents, 24 standalone `odin` CLI commands, and Claude Code lifecycle hooks** to enforce five real checks across the loop:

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
   - **Enforced guardrails:** Hooks keep reviewers strictly read-only, block secret-file reads, check for secrets and lockfile drift (`odin scan`), and ask for explicit human confirmation before outward actions (`git push`, branch/worktree creation, GitHub writes, cross-model sends, and commits on unapproved branches).

---

## More Ways to Start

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

---

## Workflow Overview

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

---

## Standalone `odin` CLI

Odin ships a standalone, zero-dependency CLI (`bin/odin`, plus `bin/odin.cmd` when placed on Windows `PATH`) so you can run the same deterministic checks outside Claude Code or inside CI. Every command emits one strict JSON envelope and supports `--schema`:

- **Setup & hygiene:** `odin init`, `odin doctor` (plus `odin doctor --tools`), `odin config --schema`, `odin clean` (dry-run by default), `odin status` (`--all`, `--brief`, `--resolve`), `odin stats`
- **Slice verification:** `odin approve`, `odin accept`, `odin preflight`, `odin reprove-red` (`--repeat 2`, `-- <cmd>` escape hatch), `odin packet`, `odin glossary`, `odin seam-fit`, `odin decide`
- **PR & quality gates:** `odin scan` (`--range`, `--all`, `--staged`, opt-in `--audit`), `odin evidence` (`--post`, `--reprove`), `odin surface`, `odin ratchet` (`--update`, `--selftest`), `odin lessons` (`check`, `list`), `odin migrations`
- **Planning & cross-model:** `odin map`, `odin import-map`, `odin board` (`--stdout`, `--text`, `--open`), `odin cross` (`packet`, `schema`, `run`, `ingest`)

Run `odin --help` to list the commands, `odin <command> --help` for one command's usage, or `odin <command> --schema` to inspect its contract.

---

## Subagent Models & Overrides

Odin's specialist subagents declare Claude Code **model tier aliases** (never hardcoded full model IDs) as a quality floor so verification-critical roles (such as `claim-verifier`, `artifact-code-reviewer`, and `artifact-coverage-reviewer`) do not silently degrade.

To override subagent model routing globally in Claude Code (for example to force a specific tier or test a newer model), set `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` in your environment. Cross-model review (`odin cross`) is always opt-in and off by default.

---

## Requirements & Optional Tools

Odin ships with **zero npm runtime dependencies** (verified on Windows, Ubuntu, and macOS via `pnpm smoke:copied`):

| Tool | Required? | What It Enables |
| --- | --- | --- |
| **Claude Code** | Required | Host runtime for `/odin:*` skills, subagents, and lifecycle hooks |
| **Node.js 24+** | Required | Runs `bin/odin`, hooks, and deterministic helpers (`bin/odin` checks Node version cleanly and respects `ODIN_NODE_BIN`) |
| **Git** | Required | Scratch-copy `reprove-red`, diff scoping, branch approvals, multi-worktree status, local cycle logs |
| **GitHub CLI (`gh`)** | Optional | Opening PRs (`/odin:pr`), syncing Wayfinder maps, posting Evidence Cards, filing `/odin:issue` drafts (`/odin:pr` falls back cleanly to a git push + compare URL when `gh` is absent) |
| **ripgrep (`rg`)**, **`ast-grep`**, **`opengrep`**, **`jscpd`**, **`likec4`**, **`osv-scanner`** | Optional | Faster structural search, taint/pattern checks, duplicate-fence detection, architecture conformance, and opt-in vulnerability audits (probed by `odin doctor --tools`; absent tools report honestly and never pass silently) |
| **Project test & quality tools** (`vitest`, `jest`, `playwright`, `pytest`, `biome`, `dependency-cruiser`, `knip`, `stryker`, etc.) | Project-dependent | Run by preflight, `reprove-red`, and review gates when present in your repo. Native presets cover Vitest, Jest, Playwright, and pytest; other stacks (Go, Rust, Bun, `node --test`) work via `-- <cmd>` or `.odin/config.json` `runners` |

---

## Trust, Privacy & What Runs Locally

Because Odin installs lifecycle hooks in Claude Code, here is everything it runs and writes:

- **Local by default:** Odin has no backend, no analytics, and no remote telemetry endpoints. Outbound actions are strictly opt-in and human-confirmed (`odin cross run`, `odin map publish --apply`, `odin evidence --post`, and `/odin:pr`).
- **Local state written:**
  - `.odin/` in your repository (artifacts, config, decisions, evidence, guidance, ratchet rules, and Defect Memory lessons). Odin does not commit it; `/odin:init` lets you choose solo-only `.git/info/exclude` or shared team `.gitignore`.
  - `<git-common-dir>/odin/` (local cycle timing shards under `cycles/`, prompt byte counts without prompt text, opt-in shadow guidance seen-marks under `guidance-seen/` pruned after 7 days, and pending `/odin:issue` drafts; never committed).
- **Hooks (`hooks/hooks.json`):**
  - `SessionStart`: timestamp and git context, a Node 24+ check, a warning if another plugin with the same hooks is enabled, session state and pending handoff restore, opt-in shadow guidance seen-mark reset after compaction, and pending `/odin:issue` drafts.
  - `PreToolUse`: read-only rules for Odin's reviewer subagents, denial of secret-file reads, explicit confirmation before outward actions (`git push`, branch/worktree creation, GitHub writes including `odin map publish --apply` and `odin evidence --post`, cross-model sends with `odin cross run`, computed `odin` subcommands, and `xargs odin`, plus commits on a branch you have not approved), and local cycle timing.
  - `PostToolUse`, `SubagentStart` / `SubagentStop`, `UserPromptExpansion`: artifact validation, duplicated-fence and citation checks, subagent output checks, approved-branch recording, opt-in shadow guidance injection (inactive unless `.odin/config.json` enables shadow mode), and local cycle timing.
  - `PermissionRequest`: auto-approves reads for Odin's read-only subagents. `PreCompact`: saves session state and resets shadow guidance seen-marks before compaction.
- **Outward writes & bug reports:** Nothing is pushed or posted to GitHub without your explicit confirmation. `/odin:issue` scrubs project paths, remotes, branch names, emails, secret-like strings, and any terms listed in `ODIN_PRIVATE_TERMS` before showing you the exact draft text.

See [SECURITY.md](./SECURITY.md) for the full threat model and vulnerability reporting instructions.

---

## Contributing & Development

```bash
pnpm install
pnpm check              # Biome lint, TypeScript 7 typecheck, depcruise, knip, Vitest
pnpm test:local         # Full Vitest run with 3x timeouts (for busy Windows machines)
pnpm test:rerun-failed  # Re-run only the test files that failed in the last full run
pnpm check:linux        # Run `pnpm check` on Linux via WSL (from a Windows checkout)
pnpm smoke:copied       # Copies tracked files without node_modules and verifies hooks + helpers
```

All checks target Windows, Ubuntu, and macOS (and run in GitHub Actions CI).

---

## What's Next

- **External PR review bot triage:** pull Greptile and CodeRabbit comments into `/odin:deep-review --pr <N>` with `claim-verifier` filtering and red-first fixes.
- **Architectural-review tuning:** additional deterministic checks (multi-write atomicity, pass-through chains, vendor fan-out, shotgun-surgery hotspots) and data-driven lens pruning.

---

## License & Credits

Released under the [MIT License](./LICENSE). See [NOTICE](./NOTICE) for third-party attributions. The birds are from a print by Ohara Koson (1877 to 1945), in the public domain.
