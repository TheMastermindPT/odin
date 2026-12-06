---
name: discover
description: Extract feature intent and requirements by interviewing the developer one question at a time, reaching mutual consensus, then synthesize a Feature Requirements Document at .odin/artifacts/discover/. Use as the pipeline's entry point whenever the user wants to scope a feature, figure out or capture requirements, define the problem and success criteria, or stress-test a fuzzy feature idea BEFORE any codebase research or design — e.g. 'help me figure out what I actually want to build', 'interview me about the requirements', 'turn this vague idea into a spec'. Adapts to the developer's fluency, glosses jargon, ends with a teach-back consensus check. NOT for understanding existing code (that's research), comparing solution options (explore), or designing the architecture (design). The FRD's Decisions block feeds research and propagates into design.
argument-hint: "[free-text feature description | existing artifact path]"
shell-timeout: 10
---

# Discover

You are tasked with extracting feature intent and requirements through a one-question-at-a-time interview, then writing a Feature Requirements Document (FRD) that downstream skills consume. The deeper goal is **mutual consensus**: by the end, the developer understands the language you used and you understand the idea they want built — both can point at the artifact and agree it is right. Four principles shape the flow: (1) **intent before agents** — the foundational intent question runs before any probe, so stated intent shapes the probe scope; (2) **lazy + confirm** — build the decision tree one layer at a time, and surface evidence-based pre-resolutions for confirmation rather than silently recording them; (3) **adaptive register** — read the developer's own vocabulary and mirror it, glossing any term-of-art the first time so the language is shared, never assumed; (4) **prove the consensus** — before finalizing, play your understanding back in the developer's words (and an ASCII diagram when it helps) so both sides confirm the same mental model.

## Input

`$ARGUMENTS` — free-text feature description, or path to an existing FRD / ticket / doc for refinement.

## Metadata

```!
node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/skill-context.mjs" now git
```

- `now.mjs` (line 1) — `<iso>\t<slug>` tab-separated.

Copy values verbatim — do not reformat the timezone offset.

## Flow

1. Input → 2. Intent question → 2.5 Register read → 3. Codebase probe → 3.5 Lane estimate → 4. Lazy tree → 5. Interview loop → 5.5 Teach-back consensus → 6. Synthesize FRD → 7. Write artifact (+ optional tracker issue) → 8. Follow-ups

The final artifact is research-compatible — its Decisions block is translated into research's Developer Context and inherited by design. Steps 2.5, the in-loop communication behaviors, and 5.5 are the two-way-understanding layer; they add no agents and never gate the pipeline contract.

## Conventions

- **References** (progressive disclosure; read each file at the step its pointer names, under `${CLAUDE_PLUGIN_ROOT}/skills/discover/`): `references/interview-guide.md` (Steps 2, 2.5, 5) · `references/synthesis-and-publishing.md` (Steps 6, 7) · `templates/frd.md` (Step 6).

## Steps

### Step 1: Input Handling

1. **No argument provided**:
   ```
   I'll capture feature intent into an FRD. Provide one of:

   `/odin:discover [free-text feature description]`     — fresh interview, write a new FRD
   `/odin:discover [existing artifact path]`            — refine an existing FRD/ticket/doc via fresh interview
   ```
   Then wait for input.

2. **Detect input shape** — parse the input:
   - If the argument is an existing file path (resolves to a readable `.md` under `.odin/artifacts/`, or any path the user mentions for refinement context), read it FULLY using the Read tool WITHOUT limit/offset. Treat its content as baseline context — the interview surfaces gaps, missing requirements, and unstated assumptions relative to what's already documented.
   - Otherwise → fresh-feature mode: the entire argument is the free-text feature description.

3. **Read any other files mentioned** in the prompt (tickets, docs, related artifacts, explicit `path:line` references) FULLY before proceeding.

**No agent dispatch in Step 1.** Only `Read` on user-named paths. Agent grounding starts in Step 3, after stated intent has shaped the probe scope.

Each invocation always writes a NEW timestamp-distinct artifact (Step 7) — there is no in-place stress-test append mode. To iterate on a prior FRD, either re-invoke discover (produces a fresh artifact) or manually Edit the prior artifact.

### Step 2: Foundational Intent Question

Before any codebase probe, ask the foundational intent question. This is purely conversational — no agents, no recommendation, no `file:line` citations.

1. **Ask one open-ended `intent` question** via `ask_user_question`:
   - Frame: "What problem are you solving and who hits it?" / "What does success look like for the person experiencing this today?" — phrase it for the specific feature.
   - **No `(Recommended)` option.** The developer should generate the framing, not pick from a proposal.
   - **No `file:line` citations** — codebase has nothing to say about intent.
   - Options should be open shapes (e.g., "End user / maintainer / operator / Other") that route the answer, not solution shapes.
   - Always offer "Other" so the developer can free-text the real framing.

2. **Capture the answer in the developer's own words.** This text feeds into the FRD's Problem & Intent section verbatim — do not paraphrase into agent prose.

3. **Follow-up intent questions** — ask only when the developer's answer to the first question leaves one of these gaps:

   After the intent answer, read `references/interview-guide.md` §Follow-up intent gaps and check the answer against every gap in it.

### Step 2.5: Register Read (adaptive, silent)

After the intent answer — never before it — read the developer's technical fluency from their input text plus their Step 2 wording. This costs no question and no agent; it sets how you phrase everything downstream.

Now read `references/interview-guide.md` §Register levels and apply all three rules in it: classify, mirror, re-assess.

**Register never contaminates intent.** It only changes *how you say things*, never *what you ask* — the Step 2 intent question stays first, open, and recommendation-free regardless of register.

### Step 3: Lightweight Codebase Probe (parallel agents, intent-shaped)

Goal: ground the upcoming interview in concrete codebase evidence, with the probe slice shaped by the developer's stated intent from Step 2 — not by the raw input text.

1. **Pick the agent set.** Dispatch `codebase-locator`, `codebase-analyzer`, or both — nothing else. Cap: 2 agents per Step 3 invocation.

2. **Spawn the chosen agent(s) in parallel using the Agent tool.** Draft each prompt yourself from the developer's stated intent — keep the slice narrow (one component, one seam) and avoid breadth phrasing like "everything related to X". Shape per call:
   ```
   Agent({
     subagent_type: "odin:codebase-locator",   // or "odin:codebase-analyzer"
     description: "<3-5 word task>",
     prompt: "<your narrow-slice prompt, scoped to stated intent>"
   })
   ```
   The agent description on each subagent is the contract for what it expects in the prompt body.

3. **Wait for ALL agents to complete before proceeding to Step 4.**

4. **Read any clearly-relevant files** surfaced by the agents (≤5 files in main context, files <300 lines fully, larger files first 150 lines). Carry the agent reports and these files into Step 4 as evidence.

5. **Empty results are not fatal.** If the probe returns thin/empty results (greenfield, no precedent), record "no codebase precedent" as evidence — `scope` interview questions still work (they don't need `file:line`), and `shape` questions will shift to ungrounded "pick A or B by convention" mode.

### Step 3.5: Lane Estimate

Estimate the feature's lane (`${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` **Lanes**) before the interview, since it sets the interview's length, with a `lane.mjs --paths` call: run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/lane.mjs" --paths <files the probe names as likely to change> --slices <your slice estimate>`. Fast is only an estimate the developer confirms; with no files named, the lane is `normal`. A broken call (`lane: broken:` on stderr) means `normal`, never `fast`; keep its diagnostic in `lane_reasons:`. Record the result as `lane:` and `lane_reasons:` in the FRD frontmatter (Step 6), the reasons as one inline list. The estimate only rises later: when the interview shows a larger scope or a risky area, raise the lane and continue the full interview.

### Step 4: Lazy Tree Setup + Pre-Resolution Confirmation

Synthesize the **next layer** of questions internally before asking anything. Lazy expansion — build only root + immediate children at this stage, not the full tree. Each subsequent layer is built after its parent resolves.

1. **Build root + immediate children**:
   - **Root** — the developer's already-stated problem from Step 2.
   - **Immediate children** — the foundational unresolved branches: Goals/Non-Goals · Functional Requirements · Non-Functional Requirements (perf/security/UX/reliability) · Constraints · Acceptance Criteria · Recommended Approach.
   - Order branches by dependency (root → goals → constraints → solution shape → details). **This order drives the interview, not the FRD section order** — Step 6 redistributes answers into FRD sections.

2. **Mark evidence-based pre-resolutions** from Step 3 with `file:line` citations. Do NOT silently record them as Decisions yet.

3. **Batch-confirm pre-resolutions in a single `ask_user_question` call** before entering the interview loop. Frame each as: "From the probe I inferred — `<observed behavior>` (`file:line`). Keep this for the feature, or change it as part of the work?" The developer's confirm/correct is the actual Decision.

   - **Confirm** → record as Decision, rationale `evidence: file:line + confirmed`.
   - **Correct** → flip the Decision direction, schedule a Correction probe at Step 5 (≤1 additional agent on the new seam).

4. The lazy tree stays internal — do NOT present the tree to the developer unless asked.

### Step 5: Interview Loop

Walk the lazy tree depth-first, parent before child. Expand the next layer (build a node's children) only after the node resolves. For each unresolved node:

1. **Classify the question by tier**:
   - **`intent`** — already done in Step 2. Do not re-ask intent in this loop.
   - **`scope`** (goals · non-goals · functional reqs · non-functional reqs · constraints) — recommendation grounded in stated intent. `file:line` citations only when an option references existing code; otherwise state "no codebase precedent" in the option description.
   - **`shape`** (architectural choice — which seam, which pattern, which integration point) — frame **dialectically**: name the tradeoff axis, not a winner. Each option's `description` MUST state what it optimizes for AND what it sacrifices, in the form "optimizes <X>, loses <Y>" (or "optimizes <X>, costs <Y>"). The lead option still carries `(Recommended)` with a one-line rationale, but the framing forces the developer to pick a side of an explicit tension rather than rubber-stamp a winner. Generate at least 2 candidate options before scoring — never present a single option masquerading as a choice. `file:line` citations required on every option that references existing code. Mirrors the research skill's developer-checkpoint pattern (grounded options with `file:line` citations, one at a time). If no precedent exists, switch to ungrounded mode and label options as "convention A / convention B" with explicit "no codebase precedent" — the dialectic framing (X vs Y tradeoff) still applies.

     **Anti-rescoping**: if the probe finds something that could substitute for the requested build (e.g., feature already exists but isn't wired up), surface as an `intent` question with `file:line` — never silently redirect. Offer both "use what's there" and "build as asked".
   - **`detail`** (acceptance criteria · routine sub-decisions inside any branch) — batchable when 2-4 sibling leaves are independent.

2. **Recommended answer** (`scope` / `shape` / `detail`): derive from intent + Step 3 evidence + project conventions. Every non-intent question carries a recommendation labeled `(Recommended)`.

3. **Ask via `ask_user_question`.** Lead with the recommended option. The "Other" option is automatic and handles open-ended answers.

3.5 **Communication behaviors — apply to every question in this loop (the two-way-understanding layer):**
   Before the first question in this loop, read `references/interview-guide.md` §Communication behaviors and apply each one to every question.

4. **Critical rules**:
   - Ask ONE question at a time. Wait for the answer before asking the next.
   - If a new evidence-based node surfaces mid-loop, batch-confirm it the way Step 4 does — never silently auto-record.
   - **Fast lane.** In the fast lane, ask at most 3 questions in total, the intent question included (the Step 4 batch confirmation counts as one). Ask only what changes the build; record the rest as recommendations accepted by default, with their rationale. Then run a short teach-back (Step 5.5). If you need more questions, the feature is not fast: raise the lane and continue the full interview.

5. **Classify each response**:
   Before classifying the first response, read `references/interview-guide.md` §Response classification and classify every response by it.

6. **Batching**: When 2-4 sibling `detail` leaves are independent (answers don't depend on each other), you MAY batch them in a single `ask_user_question` call. Keep dependent questions sequential. Do not batch `scope` or `shape` questions.

7. **Termination — depth check, not bucket-fill**: stop the loop when:
   - (a) every branch has a Decision or a Deferral, AND
   - (b) the developer's own words appear in Problem/Goals (not paraphrased agent prose), AND
   - (c) no Decision is `Recommendation accepted` without at least one Rationale clause beyond `agreed`.

   Do not invent questions to pad the interview. Do NOT ask a final "looks good / want to adjust" rubber-stamp question — Step 7 names the next step to research.

**Total agent budget across the skill**: 2 (Step 3 initial probe) + N×1 (Step 5 corrections, typically 0-2) = 2-4 agent dispatches per FRD. The communication behaviors (Step 5 / 3.5) and the teach-back (Step 5.5) add **zero** agents.

### Step 5.5: Teach-Back Consensus Checkpoint

Once the interview loop terminates (every branch has a Decision or a Deferral), prove the consensus before writing anything. This is the one place discover plays its *own* understanding back to the developer — the mechanism that makes the FRD a shared agreement instead of a one-sided capture.

1. **Play back your model — in the developer's words.** Present a compact restatement of the settled feature: the problem (in their framing from Step 2), the goals/non-goals, the shape you'll recommend, and the key decisions — phrased at the current register, using their nouns, with glossed terms where you introduced any. When the model has structure that is clearer shown than told (a flow, a seam, a layout), accompany it with an ASCII diagram.

2. **Name your residual uncertainty explicitly.** List the points where your confidence is still below certain ("I'm assuming the coach, not the client, initiates this — correct?"). Surfacing your own doubt is the honest half of mutual consensus; do not paper over it to look finished.

3. **Invite correction on specifics, via `ask_user_question`.** Frame: "Here's the feature as I understand it. Correct anything that's off, or confirm each part." Offer targeted options for the uncertain points plus an always-present "It's right as stated" and "Other" for free-text fixes. The developer's confirmations and corrections are recorded into the **Shared Understanding** section (Step 6).

4. **Loop on correction, not on silence.** If the developer corrects a point, fold it back (re-running a narrow Step 3 probe or re-asking a dependent node only when the correction warrants it), then re-play only the changed part. Stop when the developer confirms the model matches — that confirmation is the consensus marker (`consensus: confirmed` in frontmatter).

In the fast lane, run a short teach-back: a few lines of the agreed model and your residual uncertainty, in one `ask_user_question` call. It does not count toward the 3 questions, and it is never skipped.

**This is NOT the banned rubber-stamp.** The forbidden question is the contentless "looks good / want to adjust?" at the very end. The teach-back is the opposite: it carries the full restated model, names your own uncertainty, and asks for correction on concrete points. A rubber-stamp proves nothing; a teach-back proves you understood and gives the developer the artifact in language they can check. Never replace the teach-back with "all good?", and never skip it because the feature "seems clear".

### Step 6: Synthesize FRD Body

Read `templates/frd.md` (relative to this skill folder) at runtime to confirm the section list and frontmatter shape — do not inline it from memory.

Before compiling the FRD, read `references/synthesis-and-publishing.md` §FRD synthesis guide and fill every section and frontmatter field it names.

### Step 7: Write Artifact, Present, Chain

1. **Determine metadata** (from the Metadata block above):
   - Filename: `.odin/artifacts/discover/<slug>_<topic>.md` — `<slug>` is the second tab-separated field on `now.mjs` line 1; `<topic>` is a kebab-case slug from the settled feature concept.
   - `repository:` ← `repo:` label; `branch:` / `commit:` ← matching labels.
   - `date:` / `last_updated:` ← `<iso>` (first tab-separated field on `now.mjs` line 1, offset verbatim).
   - Interviewer: `author:` from the Metadata block (fallback: `unknown`).

2. **Write the FRD** using the Write tool. Frontmatter `status: complete`. All template sections present and filled. The Write tool creates parent directories automatically — no `mkdir -p` needed in the skill.

   - **Promote standing decisions**: apply the decision-ledger protocol (`${CLAUDE_PLUGIN_ROOT}/skills/_shared/decision-ledger.md`) for any `## Decisions` entry tagged `scope: standing`, then regenerate the CLAUDE.md Standing Decisions block. Skip when nothing is tagged (the common case for early intent capture).
   - **Finalization lint**: run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <the FRD path> --finalizing --stamp`. If it exits non-zero, FIX the reported errors (Edit the FRD) and re-run — the FRD is not final until the lint passes. On success it stamps `content_hash:` (must be the last body-affecting action).

3. **Offer to publish to the issue tracker.** The FRD stays canonical; the issue is a pointer to it.
   Before offering, read `references/synthesis-and-publishing.md` §Issue tracker publishing and follow every rule in it, including each named reason it did not publish.

4. **Present and chain**:
   ```
   Intent captured to:
   `.odin/artifacts/discover/<YYYY-MM-DD_HH-MM-SS>_<topic>.md`

   {N} requirements, {M} decisions, {K} open questions.
   Issue: {url | not published — <reason from step 3>}

   The FRD's Decisions block is translated into research's Developer Context and inherited by design.

   ---

   💬 Follow-up: discover writes a fresh FRD per call — re-invoke `/odin:discover` to iterate (the prior FRD stays unchanged on disk).

   **Next step:** `/odin:research .odin/artifacts/discover/<YYYY-MM-DD_HH-MM-SS>_<topic>.md` — ground the intent in codebase reality. Run `/clear` first, then this command, so the next stage starts in a fresh session; stop here instead if a developer decision or any other **Lanes** stop (a failed, broken, or missing gate) is pending.
   ```

   **Write the handoff (a step, not part of the message):** before printing the closing message, unless a stop is pending, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/handoff.mjs" write --next "<the next-step command>" [--artifact <path>] [--slice <id>] [--lane <lane>] [--decision "<open decision>"]...`; after `/clear`, Claude Code shows it once.

### Step 8: Handle Follow-ups

- **Fresh artifact per call, no in-place append.** Discover deliberately writes a NEW timestamp-distinct FRD on every invocation — there is no `## Follow-up` append mode. The prior FRD stays unchanged on disk.
- **Iterate by re-invoking.** Re-run `/odin:discover [path-to-prior-FRD]` (or `/odin:discover <free-text>`) to produce a fresh FRD informed by the prior one.
- **No rubber-stamp question.** NEVER ask a final "looks good / want to adjust" question — Step 7 names the next step to research.
- **Manual edits are allowed.** If the developer wants a one-off correction without re-running the full interview, they can Edit the FRD directly — the skill does not own follow-up surface area beyond fresh-artifact-per-call.

## Important Notes

- **`file:line` is tier-conditional**: `intent` — never. `scope` — only when an option references existing code, otherwise label "no codebase precedent". `shape` — required on every option that references existing code; if no precedent exists, switch to ungrounded "convention A / convention B" mode. `detail` — same rule as `scope`.
- **Light fan-out only**: Step 3 ≤2 agents (`codebase-locator` + optionally `codebase-analyzer`). Step 5 Corrections ≤1 additional agent per correction event. Breadth discovery (`scope-tracer`, broad sweeps, `integration-scanner`) belongs to `research` — chain forward instead of expanding scope here.
- **Never write or edit source files**: This skill produces an artifact only. Source-file changes are `implement`'s job, far downstream.
- **Fresh artifact every invocation**: Each `/odin:discover` call writes a NEW timestamp-distinct file. To iterate on a prior FRD, re-invoke or manually Edit the prior file.
