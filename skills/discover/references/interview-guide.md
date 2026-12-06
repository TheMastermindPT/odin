<!-- Read by discover SKILL.md: Step 2 after the intent answer, Step 2.5 for the register read, and Step 5 before the first question and the first response. Each section holds text moved verbatim from SKILL.md. Do not reword. -->

# Interview guide

## Follow-up intent gaps (Step 2, item 3)

   - **Missing constraints.** They said what should happen, not what
     must stay untouched or what approaches are off-limits. Constraints
     define the solution space — they rule out wrong answers before you
     design anything. A requirement says "do X." A constraint says
     "do X without touching Y and within Z." The second is worth ten
     of the first. Ask whichever the answer left open:

     *What must stay untouched?* Existing behavior, data, workflows
     the feature lives alongside. "What existing behavior or data must
     this leave alone?"

     *What approaches are off-limits?* Patterns, conventions, layer
     boundaries. "Any rules or patterns I must follow — or must not
     break?"

   - **Missing premise.** A term they used could mean two different
     things in this system, or their stated goal contradicts their
     described behavior. Ask: "When you said X, did you mean Y or Z?"
     — two concrete interpretations, not an open "what did you mean?"

     **Record every disambiguated term for the Glossary (Step 6).** The
     resolved meaning (e.g., "'session' = workout session, not browser
     session") is a shared-language entry — add it to the running glossary
     list immediately so Step 6 enumerates it without re-deriving from
     the question log.

   - **Missing urgency.** They described a problem but not what it
     blocks. Ask only when the feature connects to other work — a
     module being refactored, a future feature it enables, a deadline.
     Standalone features with no sequencing context need no urgency
     question.

   No gap → no follow-up. Move to Step 3. No cap on follow-ups — ask
   until the gaps are filled or the developer signals they're done.

## Register levels (Step 2.5)

1. **Classify register** into one of three levels, held internally:
   - **`plain`** — the developer describes the idea in everyday terms and analogies, few or no terms of art (e.g., "a thing where the coach taps record and the client hears it later"). Lead with plain words; keep any technical term in parentheses; lean toward visuals for structure.
   - **`mixed`** — some domain/dev vocabulary, some gaps (the common case). Use the term but gloss it once.
   - **`technical`** — precise, fluent vocabulary (e.g., "async upload to object storage with a signed URL"). Match discover's full density; still log a one-line glossary entry the first time a non-obvious term appears, for the shared record.

2. **Mirror, don't impose.** Adopt the developer's own nouns for the feature's concepts (their word for the entity, the action, the actor). When you must introduce your own term, that is a glossary event (see Step 5 communication behaviors).

3. **Re-assess continuously.** Register is a running estimate, not a one-shot label — if later answers are markedly more or less fluent than Step 2 suggested, shift the level and adjust phrasing from that point. Record the final level in the FRD frontmatter `register:` field (Step 6).

## Communication behaviors (Step 5, item 3.5)

   - **Gloss jargon inline + record it.** The first time you must use a term of art (seam, idempotent, non-functional requirement, debounce, RLS, …), define it in one clause in the developer's register, and add it to the running Glossary (Step 6). `plain` register: prefer the everyday word, keep the term in parentheses. `technical`: use the term directly but still log it once. The Glossary is how the developer ends up understanding your language — never skip the log.
   - **Signal your own confidence.** When you are genuinely unsure what the developer meant, say so in the question instead of guessing — lead with "I'm ~60% you mean X rather than Y" and make X and Y the options. Low confidence is a reason to ask, never to silently pick a side.
   - **Show structure as ASCII, just-in-time.** When a question is about architecture / seam / layout / flow / spatial structure and would be clearer shown than told, render an ASCII diagram inline with the question. Keep `scope` / `detail` / conceptual questions diagram-free — a UI *topic* is not automatically a visual *question*.
   - **Speak in the current register.** Phrase options and the `(Recommended)` rationale at the level set in Step 2.5, re-assessing as answers reveal more fluency or less.

## Response classification (Step 5, item 5)

   - **Decision** ("yes, that recommendation is right" / "use option B"): Record in Decisions. Resolve the node. Expand its children if any. Continue.
   - **Correction** ("no, the real intent is X" / "you missed Y"): Re-run targeted Step 3 grep on the new area; spawn at most **1 additional narrow agent per correction event** if the correction reveals a seam not yet probed. Adjust the affected subtree. Re-ask any descendants that depend on the corrected node.
   - **Misunderstanding you detect (the reverse of a Correction)**: if the developer's stated rationale contradicts the option they picked (they chose B but described A's behavior, or their reason matches a different option), do NOT record it. Surface the mismatch in one short question — "you picked B but described X, which is what A does — which did you mean?" — and resolve before recording. A Correction is the developer fixing your model; this is you catching a probable slip in either direction before it becomes a silent wrong Decision.
   - **Weak choice on merit (challenge once)**: if the pick is coherent but conflicts with a constraint the developer stated, with probe evidence (`file:line`), or a clearly cheaper option meets the same intent, do not record it silently and do not just agree. Challenge ONCE in one short question: the conflict, the reason, and the alternative — "B rewrites plan generation, which you said must stay untouched; A meets the goal without that — keep B or switch to A?" Then accept the developer's answer, never re-argue it, and record the Decision with a `**Challenged**:` line (objection + alternative + final call). Unlike a Misunderstanding, this is a deliberate choice you disagree with — the developer still decides.
   - **Scope adjustment** ("skip the UI part" / "include retries"): Update the tree — prune pruned branches, add new branches if needed. Record in Decisions. **Scope-creep**: every Decision must trace to a branch under the Step 2 request. Related-but-unrequested observations ("X is also broken") go to **Suggested Follow-ups** or trigger a one-shot expand-scope? question — never silently into Decisions.
   - **Cross-cutting answer** ("we also need audit / rate limiting / X" — affects multiple branches): Mark the new node as cross-cutting and **re-queue** it. When the walk reaches each affected parent (functional / non-functional / constraints), the cross-cutter fires under that parent's context. Same node, multiple parents resolved sequentially.
   - **Defer** ("not sure, leave for later"): Add to Open Questions. Resolve the node by deferral. Continue.
