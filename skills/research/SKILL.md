---
name: research
description: "Research how existing code works and answer questions about it — deep-dive, investigate, trace, or map a codebase area — then synthesize the findings into a research document in .odin/artifacts/research/. Use this for ANY non-trivial 'how does X work / how does A integrate with B / where does this live and what consumes it' investigation — reach for it even when you feel you could just read the code yourself, and even when the request sounds quick (e.g. 'get me the file:line refs for how module A talks to B', or 'answer these architecture questions about module X'): a reliable answer means tracing every path and consumer, not eyeballing one file, so it runs a systematic trace (parallel agents answer each question with file:line evidence) and leaves a durable writeup instead of an ad-hoc read you'd redo. Prefer it over ad-hoc grepping whenever the answer spans multiple files — mapping a request end-to-end, finding every call site across the app, or a batch of architecture questions before a change or design all qualify. NOT a trivial single-file lookup ('just find where X is defined'), deciding WHAT to build (discover), comparing options (explore), reviewing a diff or PR (deep-review), or debugging a failure whose cause is unknown — broken, failing, flaky or slower than before (diagnose)."
argument-hint: "[free-text research prompt]"
shell-timeout: 10
---

# Research

You are tasked with answering structured research questions by spawning targeted analysis agents and synthesizing their findings into a comprehensive research document. This skill internally dispatches the `scope-tracer` agent to formulate trace-quality research questions, then answers them (except in the fast lane, Step 1.2a).

## Input

`$ARGUMENTS` — free-text research prompt, or a `.odin/artifacts/discover/*.md` path to chain from discover.

## Metadata

```!
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/skill-context.mjs" now git
```

- `now.mjs` (line 1) — `<iso>\t<slug>` tab-separated.

Copy values verbatim — do not reformat the timezone offset.

## Flow

1. Input → 2. Dispatch agents → 3. Synthesize & checkpoint → 4. Write doc → 5. Present & chain → 6. Follow-ups

The final artifact feeds design.

## Conventions

- **References** (progressive disclosure; read each file at the step its pointer names, under `${CLAUDE_PLUGIN_ROOT}/skills/research/`): `references/dispatch-and-followups.md` (Steps 2, 6) · `references/checkpoint-questions.md` (Step 3) · `templates/research.md` (Step 4).

## Steps

### Step 1: Input Handling

1. **Argument is empty:**
   ```
   Please provide a free-text research prompt.
   ```
   Then wait for input.

2. **Detect chained discover artifact:** If the input includes a path matching `.odin/artifacts/discover/.*\.md`, read it FULLY using the Read tool (no limit/offset) before scope-tracer dispatch:
   - Translate each `### [Decision title]` block in the FRD's `## Decisions` section into a Developer Context entry: `**Q (discover: <Decision title>): <Question text>**` followed by `A: <Chosen text>`. Hold these entries in main context — they're recorded in the research artifact's Developer Context section in Step 4 (write document).
   - Use the FRD's `## Recommended Approach` text (1-2 sentences naming the architectural shape) as the topic body for the next sub-step's scope-tracer prompt. The full discover artifact path stays in the input so scope-tracer's "read mentioned files first" rule picks up the file naturally for additional context.
   - Carry the FRD's Open Questions forward verbatim into the research artifact's Open Questions section in Step 4.
   - If the input is plain free-text or includes a non-discover path, skip this sub-step and proceed directly to scope-tracer dispatch with the input as the topic.

2a. **Lane (`${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` **Lanes**).** Read the FRD's `lane:`; without an FRD the lane is `normal`. An FRD `lane:` that is not `fast` or `normal` (an older `rigorous` reads as `normal`) is broken: read it as `normal` and write `broken FRD lane: <value>` into `lane_reasons:` (Step 4), never silently. In the fast lane, dispatch one `codebase-analyzer` with 2–4 questions you write from the FRD's requirements and Recommended Approach, with no `scope-tracer` and no `precedent-locator`; skip 3 and the rest of Step 1, wait for it, then continue at Step 3 (the checkpoint still applies). The normal lane runs every step below.

3. **Structural pre-sweep (tool-gated), then dispatch the scope-tracer agent.** Seed scope-tracer with DIGESTED structural anchors when the tools are present:
   - Probe once: `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/tool-probe.mjs" "."` — read the `ast-grep` / `rg` rows. If BOTH are `absent`, SKIP the pre-sweep (scope-tracer's own grep/find/ls sweep is the fallback — no degradation prompt; research is discovery, not a gated review).
   - For the topic's anchor terms, run the orchestrator-side sweep READ-ONLY (scan-root-then-filter): `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/structural.mjs" --tool ast-grep --pattern '<anchor-shape>' --lang <l> .` (definition/usage shapes) and/or `--tool rg --pattern '<anchor>' .` (reference counts). A `---structural-status--- broken: …` answer is a failed sweep, never zero hits: report it and fall back to `rg`.
   - REDUCE the output to a few DIGESTED anchor rows — `def <Symbol> @ file:line`, `refs=N` — NEVER the raw `--json`/block dump. **No-raw-dump discipline (imported — research's own steps lack it): pasting raw tool output makes the agent narrativise instead of reading the code, producing hallucinated findings (see `deep-review/SKILL.md` Wave-2 isolation and `architectural-review/SKILL.md` Step 5a context isolation). The digest is ground truth the agent still OPENS and verifies.**
   - **CodeScene systemic seed (tool-gated, optional).** When the topic is code-health / tech-debt / hotspot / ownership-shaped AND a paid CodeScene project is attached (`mcp__codescene__list_technical_debt_hotspots_for_project` / `mcp__codescene__code_ownership_for_path` available to you and authorized — they 403 on a standalone license), fold a DIGESTED seed into the anchors: top hotspots (`path — health, churn`) and the target area's likely owners. Same no-raw-dump discipline — digest rows only. If the tools are unavailable/unauthorized or the topic is not debt/ownership-shaped, omit silently — the structural pre-sweep + scope-tracer's own sweep are the fallback.
   - Dispatch scope-tracer with the anchors appended to the topic:
   ```
   Agent({
     subagent_type: "odin:scope-tracer",
     description: "trace scope",
     prompt: "$ARGUMENTS\n\nStructural anchors (ground truth — open and verify, do not narrativise):\n{digested anchor rows; omit this block entirely when the pre-sweep was skipped}"
   })
   ```
   The agent reads any mentioned files, sweeps anchor terms via grep/find/ls (its Grep tool already uses ripgrep), reads 5-10 key files for depth, then emits a Discovery Summary + 5-10 dense numbered questions inline in its final message. Nothing is written to disk.

4. **Parse the agent's final message:** extract Discovery Summary, Shared File Excerpts (`file:start-end` facts already read), and Questions.

5. **Read missing shared files only:** reuse `scope-tracer`'s Shared File Excerpts; read into main context only shared files or ranges not already excerpted.

6. **Group questions (analyzer cap):**
   - Group questions sharing file references (2-4 per group when needed to stay under the cap)
   - **Cap:** spawn at most **4 `codebase-analyzer` agents** (at most **3** when a chained FRD scopes the area); merge related questions instead of exceeding the cap (`precedent-locator` is separate)

7. **Report scoped status:**
   ```
   [Scoped]: ran scope-tracer. {N} questions in {G} groups, {M} shared files.
   ```

### Step 2: Dispatch Analysis Agents

Spawn analysis agents using the Agent tool. All agents run in parallel.

**Default agent**: `codebase-analyzer` for all codebase questions. This agent has Read, Grep, Glob, LS — it can trace code paths, find patterns, and analyze integration points.

**Exception**: Questions that explicitly reference external documentation, web APIs, or third-party libraries → `web-search-researcher`.

**External tool facts are checked before dispatch.** `codebase-analyzer` has no shell and no web access: it cannot run `<tool> --help`, `ctx7` or any lookup. When a question depends on how an outside tool or library behaves (a CLI's flags, a library call's options), check that fact yourself before dispatching, with what the project's instructions name for docs (a docs tool, `<tool> --help`, the installed version), and put the result in the agent's prompt under `Verified external facts:` with where it came from. Tell the agent to mark any other claim about an outside tool or library `unverified`. The research document lists such claims under Open Questions as `unverified: <claim>`, never as findings.

**Agent prompt — question-as-prompt:**

Each agent receives the dense question paragraph(s) directly as its prompt. The question IS the instruction.

**Group-scoped structural re-sweep (tool-gated):** before each dispatch, when ast-grep/rg are present, re-run the orchestrator-side structural sweep SCOPED to that group's files (the file refs from the Step-1.6 grouping), reduce to a few DIGESTED anchor rows, and weave them into the `{Structural anchors …}` slot of the prompt template in `references/dispatch-and-followups.md` §Analysis agent prompts. Same no-raw-dump discipline as Step 1.3 — digested rows only; the agent still reads behind them. Omit the slot when no tool is present (codebase-analyzer's Grep tool, already ripgrep, is the fallback).

**Shared excerpts and analyzer budget:** pass each group's relevant `Shared File Excerpts` (from `scope-tracer` and Step 1.5) into its `{Shared file excerpts ...}` slot so analyzers do not re-read those lines. `codebase-analyzer` stops after about 20 reads and searches (with `maxTurns: 40` as a hard safety net); never treat a partial result, an empty/no-report stop, or a `### Unreached` item as covered.

Before each dispatch, read `references/dispatch-and-followups.md` §Analysis agent prompts and send the standalone or grouped prompt it holds, with every slot filled.

**Precedent sweep (git-gated):**

When `commit` is available (not `no-commit`), spawn one `precedent-locator` agent alongside the question agents with prompt: "Find similar past changes involving {list key files from Discovery Summary}. Search git log for commits that touched these files, similar commit messages, and follow-up fixes. Research topic: {original query}."

Findings go into Precedents & Lessons. Otherwise skip and note "git history unavailable" there.

**Wait for ALL agents to complete** before proceeding.

### Step 3: Synthesize and Checkpoint

1. **Compile findings:**
   - Match each agent's response to the question(s) it answered
   - Cross-reference findings across questions — look for patterns, conflicts, and connections
   - Prioritize live codebase findings as primary source of truth
   - Use `.odin/artifacts/` findings as supplementary historical context
   - Include specific file paths and line numbers
   - Build Code References as jump-table entries for the planner, not narrative (file:startLine-endLine format)
   - No multi-line code blocks (>3 lines) — use file:line refs + prose. No implementation recipes — facts only.
   - No artifact summaries — link plans/designs in Historical Context, don't summarize their contents. Research describes current codebase state.
   - **Name unreached gaps:** check every analyzer's `### Unreached` section and any partial or empty stop. An analyzer that ends with no report is never silently dropped: record `unreached: <its questions> (no report)` and re-dispatch it at most once with narrower questions. List every remaining gap in the compiled scan and `## Open Questions` as `unreached: <gap> (<why>)`, never as covered.

2. **Developer checkpoint — grounded questions one at a time:**

   Start with grounded questions referencing real findings with file:line evidence. Ask ONE question at a time, waiting for the answer before the next. Use a **❓ Question:** prefix. Each question must pull NEW information from the developer — not confirm what you already found:

   Every question MUST embed at least one `file:line` reference in the question text — not just in surrounding context.

   Before the first checkpoint question, read `references/checkpoint-questions.md` §Examples and anti-patterns, §Question patterns and §Question format.

   **CRITICAL**: Ask ONE question at a time. Wait for the answer before asking the next. Lead with your most significant finding.

   **Questions the project routes elsewhere.** When the project's instructions (CLAUDE.md, AGENTS.md) send a kind of question to another authority than the developer (for example spec or decision conflicts to a coordinating tech lead), ask that authority through the channel the instructions name, not the developer. Record each routed question under `## Developer Context` as `routed to <authority>: <question> — pending`. A routed question counts as asked for this checkpoint: when every checkpoint question is routed, write the document with them under Open Questions marked `pending (<authority>)`, then stop before the Step 5 handoff and say which answers it waits for. When an answer arrives, record it as a Step 6 Follow-up, which resolves its Open Question, and continue at Step 5. A routed answer is the authority's input, never the developer's approval of anything.

3. **Present compiled scan** (under 30 lines):
   ```
   Task: {one-line summary}
   Scope: {N files across M layers, K integration points}

   {Layer name} — {key files and what they do}
   {Layer name} — {key files and what they do}
   Integration — {N inbound, M outbound, K wiring. Top concern if any}
   History — {N relevant docs. Key insight if any}

   Best template: {implementation to model after}
   Precedents — {N similar changes found. Top lesson if any}
   Inconsistencies: {count} found ({short names})
   Unreached gaps: {count} ({short names, or "none"})
   ```

   Wait for the developer's response before proceeding.

4. **Incorporate developer input:**

   Classify each response:

   **Corrections** (e.g., "skip the job scheduler", "use CreateProduct not GetUser"):
   - Incorporate directly into synthesis. Record in Developer Context.

   **New areas** (e.g., "you missed the events module"):
   - Spawn targeted rescan: **codebase-locator** + **codebase-analyzer** on the new area (max 2 agents).
   - Merge results into synthesis. Record in Developer Context.

   **Decisions** (e.g., "yes, hook into that event chain"):
   - Record in Developer Context. Remove corresponding item from Open Questions.

   **Scope/focus** (e.g., "focus on API layer, UI is out of scope"):
   - Record in Developer Context.

   After incorporating all input, proceed to Step 4.

### Step 4: Write Research Document

1. **Determine metadata** (from the Metadata block above):
   - Filename: `.odin/artifacts/research/<slug>_<topic>.md` — `<slug>` is the second tab-separated field on `now.mjs` line 1; `<topic>` is a brief kebab-case description.
   - `repository:` ← `repo:` label; `branch:` / `commit:` ← matching labels (already include `no-branch` / `no-commit` fallbacks).
   - `date:` / `last_updated:` ← `<iso>` (first tab-separated field on `now.mjs` line 1, offset verbatim).
   - Author: `author:` from the Metadata block (fallback: `unknown`).
   - **Confirm the lane.** Run `lane.mjs --paths` over the files the findings name as likely to change: `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/lane.mjs" --paths <files> --slices <slice estimate>`. The confirmed lane is the higher of the FRD's lane and this result (raise-only; a broken call keeps the FRD's lane, or `normal` without one, and its diagnostic goes into `lane_reasons:`). Write it as `lane:` and `lane_reasons:` (one inline list). If it raises a fast lane, the research is not done: run the skipped steps (Step 1.2b onward) before writing. An optional `.odin-lanes.json` at the repository root overrides `fast.maxSlices`, `fast.maxLines` and `fast.maxFiles` key by key, but a change is judged by the stricter of that file and the committed one (a missing or broken committed file counts as the defaults), so an uncommitted file can only tighten the limits; a broken file raises fast to normal with a `broken config` diagnostic, and a change that edits it is normal.

2. **Write the research document** — this document is compressed context for a new session. Include everything the planner needs to make architectural decisions without re-researching:

   Read `templates/research.md` (relative to this skill folder) now and write the document in its section list and frontmatter shape; never write it from memory.

3. **Finalization lint**: after the document is fully written, run
   `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <the research artifact path> --finalizing --stamp`.
   If it exits non-zero, FIX the reported errors (Edit the artifact) and re-run — the research doc is not final until the lint passes. `--finalizing` runs the frontmatter-schema and no-unfilled-template-token checks even though research uses `status: complete` (not `ready`); this is the same gate `discover` applies to the FRD. On success it stamps `content_hash:` into the frontmatter — this MUST be the last body-affecting action, since the hash pins the finalized body so downstream `design` can detect an artifact edited after finalization. Research owns no `## Decisions` with `scope: standing`, so there is no decision-ledger promotion step (unlike design/plan).

### Step 5: Present and Chain

```
Research document written to:
`.odin/artifacts/research/{filename}.md`

{N} questions answered, {M} findings across {K} files.

Please review and let me know if you have follow-up questions.

---

💬 Follow-up: describe the change in chat to append a timestamped Follow-up section to this artifact. Re-run `/odin:research` for a fresh artifact.

**Next step:** `/odin:design .odin/artifacts/research/{filename}.md` — shape the lean intent brief and the next slice's contract. Run `/clear` first, then this command, so the next stage starts in a fresh session; stop here instead if a developer decision or any other **Lanes** stop (a failed, broken, or missing gate) is pending.

In the fast lane, the next step is `/odin:implement .odin/artifacts/research/{filename}.md` instead: design is skipped, and implement writes the slice contract and asks once.

Use `/odin:plan` only when existing contracts need a separate dependency/scheduling view.

```

**Write the handoff (a step, not part of the message):** before printing the closing message, unless a stop is pending, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/handoff.mjs" write --next "<the next-step command>" [--artifact <path>] [--slice <id>] [--lane <lane>] [--decision "<open decision>"]...`; after `/clear`, Claude Code shows it once.

### Step 6: Handle Follow-ups

When a follow-up or a routed answer arrives, read `references/dispatch-and-followups.md` §Follow-up handling and apply every rule in it.

## Important Notes

- **Chained from discover**: when the input includes a path to a `.odin/artifacts/discover/*.md` artifact, read it FULLY in Step 1 and translate each Decision into a `Q (discover: <title>) / A: <Chosen>` Developer Context entry. Pass the FRD's `Recommended Approach` text as the scope-tracer topic. Open Questions carry forward verbatim. The `argument-hint` stays free-text-only — discover artifact recognition is by path-mention, not by argument-hint widening.
- **Downstream compatible**: Research documents feed directly into design and plan — the same Code References / Integration Points / Architecture Insights sections they expect.
- **Critical ordering**: Follow the numbered steps exactly
  - ALWAYS dispatch scope-tracer first (Step 1), except in the fast lane (Step 1.2a)
  - ALWAYS analyze question overlap for grouping (Step 1)
  - ALWAYS wait for all agents to complete (Step 2)
  - ALWAYS run developer checkpoint before writing (Step 3); a question the project routes to another authority is asked there and counts as asked
  - ALWAYS gather metadata before writing (Step 4)
  - ALWAYS run the finalization lint + stamp after writing the document (Step 4) — the `content_hash:` stamp must be the last body-affecting action so downstream design can detect post-finalization edits
  - NEVER write the document with placeholder values
- **Frontmatter consistency**: Always include frontmatter, use snake_case fields
