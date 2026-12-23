<!-- Read by research SKILL.md: Step 2 before each analysis-agent dispatch, and Step 6 when a follow-up or a routed answer arrives. Each section holds text moved verbatim from SKILL.md. Do not reword. -->

# Dispatch prompts and follow-ups

## Analysis agent prompts (Step 2)

For standalone questions (no grouping):
```
Research topic: {topic from frontmatter}

Answer the following research question thoroughly with file:line references. Read the files mentioned, trace the code paths described, and provide a complete analysis.

{Full dense question paragraph}

{Shared file excerpts from scope-tracer for this question's files (already read; do not re-read these ranges unless you need surrounding lines or suspect a mismatch); omit when none.}

{Structural anchors for this question's files (ground truth — open and verify, do not narrativise): digested `def <Symbol> @ file:line` / `refs=N` rows from the group-scoped ast-grep/rg re-sweep; omit when no tool present.}

Provide your analysis with exact file:line references. Focus on DEPTH — trace the actual code, don't just locate it. After about 20 reads and searches, stop and write your report; list any unchecked file, path, or sub-question under `### Unreached` with why, and never present unreached code as verified.
```

For grouped questions:
```
Research topic: {topic from frontmatter}

Answer the following related research questions thoroughly with file:line references. These questions share overlapping code paths — use your cross-question context to provide deeper, more connected analysis.

Question 1: {Full dense question paragraph}

Question 2: {Full dense question paragraph}

{Shared file excerpts from scope-tracer for this group's files (already read; do not re-read these ranges unless you need surrounding lines or suspect a mismatch); omit when none.}

{Structural anchors for this group's files (ground truth — open and verify): digested rows from the group-scoped re-sweep; omit when no tool present.}

For each question, provide your analysis with exact file:line references. Note connections between the questions where the same code serves multiple roles. Focus on DEPTH — trace the actual code, don't just locate it. After about 20 reads and searches, stop and write your report; list any unchecked file, path, or sub-question under `### Unreached` with why, and never present unreached code as verified.
```

## Follow-up handling (Step 6)

- **Append, never rewrite.** Edit the artifact to add a `## Follow-up Research {ISO 8601 timestamp}` section. Prior content stays immutable.
- **Bump frontmatter.** Update `last_updated` + `last_updated_by`; set `last_updated_note: "Added follow-up research for <brief description>"`.
- **Re-stamp after the append.** A follow-up append changes the body, so the finalized `content_hash:` is now stale. After editing, re-run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/validate-artifact.mjs" <the research artifact path> --finalizing --stamp` — the re-stamp is the deliberate re-finalization that keeps the hash matching the (intentionally) extended body, so a downstream consumer's staleness check does not false-trip on your own append.
- **Re-dispatch narrowly.** Spawn ≤1–2 fresh analysis agents scoped to the new question. Do NOT re-run the full skill.
- **When to re-invoke instead.** If scope changed materially (different feature surface, different research target), re-run `/odin:research` for a fresh artifact. The previous block's `Next step:` stays valid for the existing artifact.
