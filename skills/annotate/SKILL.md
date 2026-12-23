---
name: annotate
description: "Generate or refresh Living Guidance across a codebase using one engine with two modes: default inline (AGENTS.md per layer plus a 1-line @AGENTS.md CLAUDE.md shim and a root index of nested guides) or opt-in shadow (.odin/guidance/<folder>/architecture.md). Use when onboarding agents to a codebase, generating per-folder architecture guides, or refreshing stale guidance reported by odin status or odin doctor."
argument-hint: "[target-directory] [mode=inline|shadow] [refresh]"
allowed-tools: Agent, Read, Write, Edit, Bash(*), Glob, Grep, ask_user_question
shell-timeout: 15
---

# Annotate

## Read First

READ `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` and `${CLAUDE_PLUGIN_ROOT}/skills/_shared/maps-and-guidance.md` before starting. Check `.odin/config.json` (if present) for `guidance.mode` (`inline` default, `shadow` opt-in). In a linked worktree without its own config, the main checkout's file is the one that counts: read it there, and edit it there when the developer agrees to a change. An explicit `mode=inline` or `mode=shadow` in `$ARGUMENTS` overrides the default for this run. Never reference scripts or hooks that do not exist in the plugin.

## Output Modes

- **Inline mode (default):**
  - Writes `AGENTS.md` at the repository root and each confirmed target folder.
  - Writes a 1-line `CLAUDE.md` shim containing exactly `@AGENTS.md` beside each `AGENTS.md` so Claude Code expands nested guides on demand while other tools read `AGENTS.md` directly. If a folder already has a non-shim `CLAUDE.md`, ask the developer before replacing or merging it; never silently overwrite custom rules.
  - Root `AGENTS.md` includes a `## Nested Guides` index listing every subfolder guide. Subagents receive applicable guidance through `odin packet`.
  - When root `CLAUDE.md` is an `@AGENTS.md` shim, `regen-decisions-index.mjs` writes and checks the `## Standing Decisions` block inside root `AGENTS.md`.
- **Shadow mode (`mode=shadow` or `.odin/config.json` `"guidance": { "mode": "shadow" }`):**
  - Writes `.odin/guidance/architecture.md` (root) and `.odin/guidance/<folder>/architecture.md` (subfolders).
  - Served on demand by the opt-in PostToolUse guidance injector (4 KB per file, 16 KB per call, deduped per `(session_id, agent_id)`, reset on compaction). The injector activates only when `.odin/config.json` sets `"guidance": { "mode": "shadow" }`. If the developer passed `mode=shadow` and `.odin/config.json` does not yet enable shadow mode, ask via `ask_user_question` before writing or updating `.odin/config.json` to enable it.

## Refresh Mode

When `$ARGUMENTS` includes `refresh` (or when updating stale guidance reported by `odin status` or `odin doctor`):

1. Run `odin doctor` and inspect the `guidance` check (or `odin status`) for stale or uncommitted files.
2. For each stale file, start from the exact refresh scope that `odin doctor` / `odin status` already computed (which excludes guided subfolders and, for the root guide, non-structural commits). Inspect the full diff for any file in that scope before editing:
   `git --no-optional-locks log -1 --format=%H -- <guidance-file>`
   `git --no-optional-locks diff <last-sha>..HEAD -- <file-from-scope>`
3. Update only the affected folders and sections using those real changes (never re-scan untouched folders unless the developer asks for a full pass). Skip to Step 4 to confirm any newly surfaced conventions or invariants, then write and verify.

## Step 1: Read Mentioned Files and Gather Evidence-Backed Recon

1. Read any files the user named directly, in full (no limit or offset).
2. Run deterministic recon before dispatching agents:
   - Run `odin doctor` to collect verified test runners, runner roots, ambiguities, and existing guidance staleness.
   - Run quantified structure and churn metrics on the target path:
     `node "${CLAUDE_PLUGIN_ROOT}/skills/architectural-review/_helpers/metrics.mjs" "<target-directory>"`
     Extract `---churn-hotspots---`, `---co-change-candidates---`, and `---co-change-groups---` so target selection and developer questions are anchored in real history rather than guesswork. If `metrics.mjs` reports a degraded note or thin history, note it honestly and continue.
   - Run exact structure recon on the target path:
     `node "${CLAUDE_PLUGIN_ROOT}/skills/annotate/_helpers/recon.mjs" "<target-directory>"`
     It prints exact per-folder file counts from git (`---folders---`, ignored files excluded) plus `---workspaces---`, `---manifests---`, `---dependencies---` and `---config-files---`. On exit 1 with a `broken` `target` row, show its `recon: broken:` line and stop. With only manifest rows, keep the counts, show the lines and ask the developer how to go on. Never estimate a count or treat a broken manifest as empty. When a `note:` says `showing` (a cap), rerun recon on the largest subfolders listed before Step 2.
3. Dispatch one Pass 1 `odin:codebase-locator` agent with the recon output in its prompt: classify the architecture pattern, top-level layers, frameworks, and sub-layers with distinct roles from that output and path shape only. Counts come from recon, never from the agent.

## Step 2: Confirm Target Folders

Wait for Pass 1 to finish. Select targets in two passes:

1. **Top-level pass:** apply the Depth Rules below to each architectural layer.
2. **Decomposition pass (add, never replace):** promote distinct sub-layers whose recon `total=` count is > 10 as additional targets alongside their parent; never drop the parent.

**Depth Rules:**
- Create a guide when a folder represents a distinct architectural layer, enforces unique patterns or boundaries not captured by its parent, owns a distinct concern (for example migrations or persistence adapters), or is a composite app/package root.
- Skip a folder when it only groups DTOs/entities following the parent's exact pattern and adds no unique constraint.

Present the proposed file list (naming `inline` or `shadow` mode and highlighting `metrics.mjs` hotspots) and confirm with one `ask_user_question` (options: Proceed, Add folders, Remove folders, Switch mode). Never dispatch Pass 2 without confirmation.

## Step 3: Pass 2 Parallel Layer Analysis

For each confirmed target folder, spawn two read-only agents in parallel (all in one batch):

- `odin:codebase-analyzer`: responsibility, inbound consumers, outbound architectural dependencies (frameworks that impose conventions, not utility libs), directory-level module structure (architectural annotations, never enumerating individual files), and layer boundaries.
- `odin:codebase-pattern-finder`: distinct recurring patterns with short, generalized idiomatic code examples (constructor/signatures, error handling, boundary contracts) and repeatable step-by-step workflows (such as adding a new service, route, entity, component, or test).

## Step 4: Developer Checkpoint (Invariants, Ambiguities, and Glossary)

Wait for Pass 2. Present a concise 2-to-3-line findings summary per folder (patterns, boundaries, `metrics.mjs` co-change pairs, verified commands from `odin doctor`).

Do NOT draft guides yet. Ask grounded questions (one at a time for dependent questions, or batched up to 4 independent questions in `ask_user_question`) covering only what code alone cannot settle:

1. **Competing patterns or hidden coupling:** resolve canonical vs legacy styles and explain non-obvious `metrics.mjs` co-change pairs.
2. **Critical Invariants:** ask what invariants must never break in this codebase (ordering, idempotency, security or tenant boundaries, ownership rules, forbidden shortcuts) that static analysis or code alone does not make obvious.
3. **Domain vocabulary (`GLOSSARY.md` seed):** if overloaded or domain-specific terms appeared during analysis and no root `GLOSSARY.md` exists (or key terms are missing), ask whether to seed or update root `GLOSSARY.md` (pure domain definitions only, zero implementation details; read automatically by `odin packet` and `odin glossary`).

Fold developer answers directly into the synthesis before drafting.

## Step 5: Draft and Self-Review (Subfolders First, Root Last)

No YAML frontmatter in guidance files: pure Markdown only.

### Subfolder guide structure (max 100 lines of unconditional content)

- `# <Layer Name>`
- `## Responsibility` (1-2 sentences)
- `## Architectural Dependencies` (only libraries that impose patterns or constraints; strip plain utilities)
- `## Consumers`
- `## Module Structure` (4-7 grouped directory entries using architectural annotations; never enumerate individual files)
- `## <Specific Pattern Name> (<Key Constraint>)` (one H2 per real pattern, each with a concise generalized fenced code example or a single-line source pointer)
- `## Critical Invariants and Boundaries` (`NO <X>: <why>`, plus developer-confirmed invariants)
- Optional `<important if="<narrow action trigger>">` blocks for repeatable workflows or testing conventions (narrow triggers only, never broad triggers like "writing code"; conditional blocks do not count against the 100-line unconditional budget).
- Active Defect Memory lessons from `/odin:graduate` mirror their notes inside closed `<important if="...">` blocks tagged with `<!-- odin-lesson: <id> -->`. Preserve those markers when refreshing a guide, and run `odin lessons check` to verify both lesson notes and the 100-line subfolder unconditional budget mechanically.

### Root guide structure (drafted last)

- `# Project Overview` (1-2 sentences)
- `## Architecture` (compact map and dependency direction; never duplicate subfolder details)
- `## Commands` (bare table of verified commands from manifests and `odin doctor`; never wrapped in `<important if>`)
- `## Nested Guides` (bulleted index of every subfolder guide path and its one-line scope, so tools with imperfect nested loading can find them)
- `## Critical Invariants` (repo-wide invariants confirmed in Step 4)
- Optional cross-cutting `<important if="<narrow trigger>">` blocks (vertical-slice checklists point to subfolder guides instead of duplicating them).

### Self-review checklist (fix before writing)

- Remove utility libraries from Dependencies and any rule already enforced by linters or formatters.
- Group Module Structure to 4-7 entries.
- Verify every pattern H2 contains an idiomatic code example or a one-line source file pointer.
- Verify root does not duplicate any subfolder guide.
- Verify subfolder unconditional content stays within 100 lines.

## Step 6: Write and Report

Write all confirmed guidance files in one batch (plus 1-line `@AGENTS.md` `CLAUDE.md` shims in `inline` mode, and `GLOSSARY.md` only if the developer agreed in Step 4). In `shadow` mode, if `.odin/config.json` does not yet set `"guidance": { "mode": "shadow" }`, update `.odin/config.json` only after developer confirmation (preserving all existing keys); otherwise note clearly that the PostToolUse injector stays inactive until shadow mode is enabled in `.odin/config.json`. If writing in `inline` mode with a root `@AGENTS.md` shim and `.odin/decisions/` has accepted standing decisions, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/regen-decisions-index.mjs"` so the `Standing Decisions` index stays in sync inside root `AGENTS.md`.

Report a concise table of created or updated files (path, line count, mode) and note that staleness is tracked automatically from git history in `odin status`, `odin doctor`, and `odin packet` with no extra state file.
