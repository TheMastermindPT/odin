---
name: research
description: "Research how existing code works and answer questions about it — deep-dive, investigate, trace, or map a codebase area — then synthesize the findings into a research document in .odin/artifacts/research/. Use this for ANY non-trivial 'how does X work / how does A integrate with B / where does this live and what consumes it' investigation — reach for it even when you feel you could just read the code yourself, and even when the request sounds quick (e.g. 'get me the file:line refs for how module A talks to B', or 'answer these architecture questions about module X'): a reliable answer means tracing every path and consumer, not eyeballing one file, so it runs a systematic trace (parallel agents answer each question with file:line evidence) and leaves a durable writeup instead of an ad-hoc read you'd redo. Prefer it over ad-hoc grepping whenever the answer spans multiple files — mapping a request end-to-end, finding every call site across the app, or a batch of architecture questions before a change or design all qualify. NOT a trivial single-file lookup ('just find where X is defined'), deciding WHAT to build (discover), comparing options (explore), reviewing a diff or PR (deep-review), or writing/generating test cases for a feature (write-test-cases)."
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
   - REDUCE the output to a few DIGESTED anchor rows — `def <Symbol> @ file:line`, `refs=N` — NEVER the raw `--json`/block dump. **No-raw-dump discipline (imported — research's own steps lack it): pasting raw tool output makes the agent narrativise instead of reading the code, producing hallucinated findings (see `deep-review/SKILL.md` Wave-2 isolation + `architectural-review/SKILL.md:230`). The digest is ground truth the agent still OPENS and verifies.**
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

4. **Parse the agent's final message** as the questions artifact body. Extract: Discovery Summary (3-5 sentence file-landscape overview), Questions (numbered dense 3-6 sentence paragraphs).

5. **Read key shared files** referenced across multiple questions into main context — especially shared utilities, type definitions, and integration points that multiple questions mention.

6. **Analyze question overlap for grouping:**
   - Parse all question paragraphs and extract file references from each
   - Identify questions that share 2+ file references — these are candidates for grouping
   - Group related questions together (2-3 questions per group max)
   - Questions with no significant file overlap remain standalone
   - Target: 3-6 agent dispatches total (grouped + standalone)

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

**Group-scoped structural re-sweep (tool-gated):** before each dispatch, when ast-grep/rg are present, re-run the orchestrator-side structural sweep SCOPED to that group's files (the file refs from the Step-1.6 grouping), reduce to a few DIGESTED anchor rows, and weave them into the `{Structural anchors …}` slot in the template. Same no-raw-dump discipline as Step 1.3 — digested rows only; the agent still reads behind them. Omit the slot when no tool is present (codebase-analyzer's Grep tool, already ripgrep, is the fallback).

For standalone questions (no grouping):
```
Research topic: {topic from frontmatter}

Answer the following research question thoroughly with file:line references. Read the files mentioned, trace the code paths described, and provide a complete analysis.

{Full dense question paragraph}

{Structural anchors for this question's files (ground truth — open and verify, do not narrativise): digested `def <Symbol> @ file:line` / `refs=N` rows from the group-scoped ast-grep/rg re-sweep; omit when no tool present.}

Provide your analysis with exact file:line references. Focus on DEPTH — trace the actual code, don't just locate it.
```

For grouped questions:
```
Research topic: {topic from frontmatter}

Answer the following related research questions thoroughly with file:line references. These questions share overlapping code paths — use your cross-question context to provide deeper, more connected analysis.

Question 1: {Full dense question paragraph}

Question 2: {Full dense question paragraph}

{Structural anchors for this group's files (ground truth — open and verify): digested rows from the group-scoped re-sweep; omit when no tool present.}

For each question, provide your analysis with exact file:line references. Note connections between the questions where the same code serves multiple roles. Focus on DEPTH — trace the actual code, don't just locate it.
```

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

2. **Developer checkpoint — grounded questions one at a time:**

   Start with grounded questions referencing real findings with file:line evidence. Ask ONE question at a time, waiting for the answer before the next. Use a **❓ Question:** prefix. Each question must pull NEW information from the developer — not confirm what you already found:

   Every question MUST embed at least one `file:line` reference in the question text — not just in surrounding context. Examples:

   - "❓ Question: `src/events/orders.ts:45-67` has 3 event hooks but no error recovery path. Is there a retry mechanism elsewhere I'm not seeing?"
   - "❓ Question: Pattern-finder found manual mapping at `src/services/OrderService.ts:45` (8 uses) vs AutoMapper at `src/services/UserService.ts:12` (2 uses). Which should new code follow?"
   - "❓ Question: Precedent commit `abc123` required a follow-up fix at `src/handlers/key.ts:158` for connection leak. Should we account for that pattern in this design?"

   Anti-patterns — NEVER ask these:
   - "Is this research to understand X or prepare for Y?" — confirmatory, pulls zero new information
   - "Does this look correct?" / "Should I continue?" — asks developer to validate YOUR work instead of providing NEW context
   - Questions without `file:line` — if you can't ground it in code, it's not a research question

   **Question patterns by finding type:**

   - **Pattern conflict**: "Found 2 implementations of {X} — which is canonical?" with options citing `file:line` + occurrence count
   - **Scope boundary**: "Question {N} references files {A,B,C} but analysis shows {D} is the real integration point. Extend scope?" with yes/no + "describe what I missed"
   - **Priority override**: "Questions Q1 and Q2 have competing implications for {area}. Which is load-bearing?" with options
   - **Integration ambiguity**: "Found no connection between {X} and {Y}. Is there an indirect path?" (free-text — can't predict the answer)

   **Choosing question format:**

   - **`ask_user_question` tool** — when your question has 2-4 concrete options from code analysis (pattern conflicts, integration choices, scope boundaries, priority overrides). The user can always pick "Other" for free-text. Example:

     > Use the `ask_user_question` tool with the following question: "Found 2 patterns for retry logic — which is canonical?". Header: "Pattern". Options: "Event-sourced retry (Recommended)" (`src/events/orders.ts:45-67` — 3 hooks, matches precedent commit `abc123`); "Direct retry loop" (`src/services/OrderService.ts:112` — single use, no event traceability).

   - **Free-text with ❓ Question: prefix** — when the question is open-ended and options can't be predicted (discovery, "what am I missing?", corrections). Example:
     "❓ Question: `src/events/orders.ts:45-67` has 3 event hooks but no error recovery path. Is there a retry mechanism elsewhere I'm not seeing?"

   **Anti-pattern** — do NOT dump a verbose paragraph mixing analysis with a trailing question:

   ❌ "The premise inversion is load-bearing for prioritization — it means Site A is a no-op, and the real bloat only hits general-purpose dispatches. Given this, where is the bloat actually landing? Do your skills dispatch named bundled agents — in which case append-mode is irrelevant — or general-purpose — in which case it IS the dominant source?"

   ✅ Extract the 2 concrete options and call `ask_user_question`: "Where is the prompt bloat landing?". Header: "Bloat source". Options: "Named bundled agents (Recommended)" (Skills dispatch `codebase-analyzer` etc. — `prompt_mode: "replace"`, no parent inheritance); "General-purpose agent" (`default-agents.ts:11-28` — `promptMode: "append"`, inherits full parent prompt).

   **Batching**: When you have 2-4 independent questions (answers don't depend on each other), you MAY batch them in a single `ask_user_question` call. Keep dependent questions sequential.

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

   ```markdown
   ---
   date: {Current date and time with timezone in ISO format}
   author: {`author:` from Metadata block}
   commit: {Current commit hash}
   branch: {Current branch name}
   repository: {Repository name}
   topic: "{User's Research Topic}"
   tags: [research, codebase, relevant-component-names]
   status: complete
   lane: {fast | normal — the confirmed lane from Step 4.1}
   lane_reasons: {inline list of the lane reasons}
   last_updated: {Same ISO timestamp as `date:` above}
   last_updated_by: {`author:` from Metadata block}
   ---

   # Research: {User's Research Topic}

   ## Research Question
   {Original user query from questions artifact}

   ## Summary
   {High-level findings answering the user's question}

   ## Detailed Findings

   ### {Component/Area 1}
   - Finding with reference (`file.ext:line`)
   - Connection to other components
   - Implementation details

   ### {Component/Area 2}
   ...

   ## Code References
   - `path/to/file.py:123` — Description of what's there
   - `another/file.ts:45-67` — Description of the code block

   ## Integration Points
   {All connections to the researched area. Enumerate each consumer, dependency, and wiring point with file:line. Source from the questions artifact's Discovery Summary + new connections found by analysis agents.}

   ### Inbound References
   - `path/to/consumer.ext:line` — {What references the component and how}

   ### Outbound Dependencies
   - `path/to/dependency.ext:line` — {What the component depends on}

   ### Infrastructure Wiring
   - `path/to/config.ext:line` — {DI, routes, events, jobs, middleware}

   ## Architecture Insights
   {Patterns, conventions, and design decisions discovered}

   ## Precedents & Lessons
   {N} similar past changes analyzed.

   ### Precedent: {what was added/changed}
   **Commit(s)**: `hash` — "message" (YYYY-MM-DD)
   **Blast radius**: N files across M layers
     layer/ — what changed

   **Follow-up fixes**:
   - `hash` — "message" (date) — what went wrong

   **Lessons from docs**:
   - .odin/artifacts/path/to/doc.md — key lesson extracted

   **Takeaway**: {one sentence — what to watch out for}

   ### Composite Lessons
   - {Composite lesson 1 — most recurring pattern first, with relevant `commit hash` inline}
   - {Composite lesson 2}

   ## Historical Context (from `.odin/artifacts/`)
   {Links only — one line per doc, no summaries of their contents}
   - `.odin/artifacts/something.md` — {one-line description of what this doc covers}

   ## Developer Context
   **Q (`file.ext:line`): {Question grounded in specific code reference}**
   A: {Developer's answer}

   ## Related Research
   - {Links to other research documents}

   ## Open Questions
   {Only questions NOT resolved during checkpoint}
   ```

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

- **Append, never rewrite.** Edit the artifact to add a `## Follow-up Research {ISO 8601 timestamp}` section. Prior content stays immutable.
- **Bump frontmatter.** Update `last_updated` + `last_updated_by`; set `last_updated_note: "Added follow-up research for <brief description>"`.
- **Re-stamp after the append.** A follow-up append changes the body, so the finalized `content_hash:` is now stale. After editing, re-run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <the research artifact path> --finalizing --stamp` — the re-stamp is the deliberate re-finalization that keeps the hash matching the (intentionally) extended body, so a downstream consumer's staleness check does not false-trip on your own append.
- **Re-dispatch narrowly.** Spawn ≤1–2 fresh analysis agents scoped to the new question. Do NOT re-run the full skill.
- **When to re-invoke instead.** If scope changed materially (different feature surface, different research target), re-run `/odin:research` for a fresh artifact. The previous block's `Next step:` stays valid for the existing artifact.

## Important Notes

- **Analysis only**: This skill answers questions. Question formulation is delegated to the scope-tracer subagent at Step 1.
- **Single entry point**: Free-text research prompt. Claude Code substitutes the arguments (`$ARGUMENTS`); scope-tracer runs in-band before analysis dispatch, except in the fast lane (Step 1.2a).
- **Chained from discover**: when the input includes a path to a `.odin/artifacts/discover/*.md` artifact, read it FULLY in Step 1 and translate each Decision into a `Q (discover: <title>) / A: <Chosen>` Developer Context entry. Pass the FRD's `Recommended Approach` text as the scope-tracer topic. Open Questions carry forward verbatim. The `argument-hint` stays free-text-only — discover artifact recognition is by path-mention, not by argument-hint widening.
- **Grouped dispatch**: Related questions are batched per agent based on file overlap. Default agent: codebase-analyzer. This reduces token waste from redundant file reads and lets agents build cross-question context.
- **Downstream compatible**: Research documents feed directly into design and plan — the same Code References / Integration Points / Architecture Insights sections they expect.
- **Agent-message parsing**: scope-tracer emits Discovery Summary + numbered Questions inline in its final assistant message; parse the agent's final-message text (no file write).
- **Critical ordering**: Follow the numbered steps exactly
  - ALWAYS dispatch scope-tracer first (Step 1), except in the fast lane (Step 1.2a)
  - ALWAYS analyze question overlap for grouping (Step 1)
  - ALWAYS wait for all agents to complete (Step 2)
  - ALWAYS run developer checkpoint before writing (Step 3); a question the project routes to another authority is asked there and counts as asked
  - ALWAYS gather metadata before writing (Step 4)
  - ALWAYS run the finalization lint + stamp after writing the document (Step 4) — the `content_hash:` stamp must be the last body-affecting action so downstream design can detect post-finalization edits
  - NEVER write the document with placeholder values
- **Frontmatter consistency**: Always include frontmatter, use snake_case fields
