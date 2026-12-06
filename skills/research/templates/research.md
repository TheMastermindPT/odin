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
