<!-- Read by discover SKILL.md: Step 6 before compiling the FRD, and Step 7 before offering the tracker issue. Each section holds text moved verbatim from SKILL.md. Do not reword. -->

# FRD synthesis and publishing

## FRD synthesis guide (Step 6)

Compile interview output into the FRD. The interview's logical order (problem → goals → constraints → solution → details) is decoupled from the FRD's section order — redistribute answers into the template buckets here:

- **Summary** — 2-3 sentences capturing the settled feature concept.
- **Problem & Intent** — the developer's framing from Step 2, in their own words. Verbatim where possible.
- **Goals / Non-Goals** — explicit in/out lists from the interview.
- **Functional Requirements** — numbered, each independently testable.
- **Non-Functional Requirements** — perf, security, UX, accessibility, reliability constraints.
- **Constraints & Assumptions** — environmental, technical, schedule, organizational.
- **Acceptance Criteria** — observable pass conditions a reviewer can check. Each MUST name a concrete command, output, or visible behavior (e.g., "running `npm test` exits 0", "`/odin:X` writes `path/to/Y`"). Reject vague phrasing like "feature works correctly" or "UX is acceptable".
- **Recommended Approach** — 1-2 sentences naming the architectural shape implied by the decisions (e.g., "new command in `packages/odin-pi/extensions/`, output to stdout, no persistence"). This text is what `research` passes to `scope-tracer` as the topic for breadth grounding.
- **Decisions** — full Q/A log per decision: `### [title]` + `**Question**:` (text as asked, or "Pre-resolved from codebase evidence — confirmed in Step 4") + `**Recommended**:` (or "n/a — `intent` question") + `**Chosen**:` (developer's pick or evidence-derived answer) + `**Rationale**:` (1 line — why, or `evidence: path/to/file.ext:line + confirmed` for codebase-derived) + `**Challenged**:` (only when Step 5 challenged the pick on merit). This block is the inheritance hook into research's Developer Context. **Standing decisions (opt-in):** a decision that must bind future work beyond this feature can be promoted to the repo's decision ledger by adding `scope: standing`, `key: <kebab-case>`, and `rule: <one sentence>` to its entry — rare at intent-capture time; default is feature-local (no tag). Full protocol: `${CLAUDE_PLUGIN_ROOT}/skills/_shared/decision-ledger.md`.
- **Open Questions** — only items the developer explicitly deferred.
- **Suggested Follow-ups** — related-but-out-of-scope items surfaced during the probe or interview that the developer did NOT add to scope (per the Step 5 scope-creep guardrail). One line per item: what was observed and where (`file:line` when applicable). Omit the section entirely if empty.
- **Glossary** — every term of art you introduced, paired with the one-line plain-language meaning in the developer's register (from the Step 5 gloss-and-record behavior). Also includes any developer term disambiguated during Step 2 (e.g., "'session' = workout session, not browser session"). This is the shared-language record; it lets the developer re-read the FRD without re-learning your vocabulary. Omit only if no term was ever introduced (rare).
- **Shared Understanding** — the teach-back outcome from Step 5.5: a short restatement of the agreed model in the developer's words, the points they corrected during teach-back (what changed), and any residual uncertainty they confirmed as acceptable. This section is the consensus proof — it shows both sides agreed, not just that the developer answered questions.
- **References** — input files, mentioned tickets, related artifacts.

Frontmatter additions for template_version 2: `register:` (`plain` / `mixed` / `technical` — the final level from Step 2.5) and `consensus:` (`confirmed` once the Step 5.5 teach-back is accepted; `partial` if the developer deferred on residual uncertainty). Lane fields: `lane:` and `lane_reasons:` from Step 3.5, raised by anything the interview found; `validate-artifact.mjs` rejects a value other than `fast` or `normal` (an older `rigorous` reads as `normal`), and a lane without its reasons.

## Issue tracker publishing (Step 7, item 3)

   - **Find the tracker** in the repo's own docs (e.g. `docs/agents/issue-tracker.md`, tracker mentions in `CLAUDE.md` / `AGENTS.md` / `CONTRIBUTING.md`) and follow their conventions (repo, labels, title, commands). None documented but `git remote -v` shows a GitHub remote → default to GitHub Issues via `gh`. If Step 1's input was an existing issue, offer to update it instead of creating a duplicate.
   - **Show, then ask.** Present the exact title and body (Summary, Goals, Acceptance Criteria, the FRD path) and ask via `ask_user_question`: Publish / Edit first / Skip. Never publish without an explicit Publish. The approval hook then shows a second confirmation for the `gh` command; tell the developer it follows, and never try to avoid it.
   - **On Publish**, run the documented command (default `gh issue create --title … --body-file …`), then Edit `issue: <url>` into the FRD frontmatter — `content_hash` covers the body only, so no re-stamp.
   - **Name the reason it did not publish, one distinct line each:** no tracker found (no docs, no GitHub remote) · `gh` not installed · `gh` not authenticated (`gh auth status` fails) · publish command failed (quote its error) · developer chose Skip. The FRD stays complete; never report an unpublished FRD as published.
