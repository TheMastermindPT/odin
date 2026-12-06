<!-- Emitted by deep-review SKILL.md Step 7. Placeholders in {braces} are filled at emission; section-omission rules live in references/artifact-and-presentation.md. -->
---
template_version: 2
date: {Current date and time with timezone in ISO format}
author: {User from injected git context}
repository: {Repository name}
branch: {Current branch name}
commit: {Current commit hash}
review_type: {commit | pr | staged | working}
scope: "{What was reviewed}"
scope_strategy: {first-parent | explicit-range | working-tree}
in_scope_files_count: {N}
signal: {high | normal}
status: ready
review_status: complete
merge_status: {blocked | clear}
severity: { critical: {C}, important: {I}, suggestion: {S}, discuss: {D} }
verification: { verified: {V}, weakened: {W}, falsified: {F}, resolved: {VR}, unverifiable: {VU} }
blockers_count: {B}
tags: [code-review]
---

# Code Review — {Scope}

**Commit:** `{hash}` · **Status:** `ready` · **Findings:** {C}🔴 · {I}🟡 · {S}🔵 · {D}💭 · **Verification:** {V}✓ / {W}− / {F}✗ / {VR}↺ / {VU}? · **Signal:** `{high | normal}`

## Top Blockers

1. **{ID}** — {one-line headline}
2. **{ID}** — {one-line headline}

---

## Legend

```text
Severity    🔴 fix before merge   🟡 fix soon   🔵 nice to have   💭 discuss
ID prefix   I interaction   Q quality   S security   G gap
Verify      ✓ verified   − weakened (demoted)   ✗ falsified (dropped)   ↺ resolved (withdrawn)   ? unverifiable (kept)
Annotate    [precedent-weighted]   [cascade: <kind>]   [subsumed-by <ID>]
```

---

## 🔴 Critical

### {ID} 🔴 {short headline} `{annotation?}`

**Where**
`{file:line}`

**Code**
```{lang}
{verbatim line(s) from the file}
```

**Why**
{1–2 sentences: mechanism, not symptom}

**Fix**
{one sentence, imperative}

**Alt**
{optional: alternative fix}

---

## 🟡 Important

### {ID} 🟡 {short headline} `{annotation?}`

**Where**
`{file:line}`

**Code**
```{lang}
{verbatim line(s)}
```

**Why**
{mechanism}

**Fix**
{action}

---

## 🔵 Suggestions

### {ID} 🔵 {short headline}

**Where**
`{file:line}`

**Fix**
{action}

---

## 💭 Discussion

### {ID} 💭 {question / architectural concern}

**Where**
`{file:line}`

**Why**
{what the reviewer wants the author to consider}

---

## Pattern Analysis

| Peer            | Mirrored | Missing | Diverged | Intentional |
| --------------- | -------: | ------: | -------: | ----------: |
| `{peer file}`   |      {M} |    {Mi} |      {D} |         {A} |

**Missing/Diverged rows drive:** {finding IDs}

**Key divergences from peer**
- {divergence one}
- {divergence two}

---

## Impact

| Consumer        | Change           | Findings |
| --------------- | ---------------- | -------- |
| `{file:line}`   | {change class}   | {IDs}    |

---

## Precedents

| Commit    | Subject          | Follow-ups                                              |
| --------- | ---------------- | ------------------------------------------------------- |
| `{hash}`  | {commit subject} | {30d follow-ups, or "NOT ancestor of {TIP}", or note}   |

**Recurring lessons (most → least frequent)**

1. {composite lesson}
2. ...

---

## Spec Conformance

{status line — always present; e.g. `no linked issue found (searched: PR body, branch name, commit messages)`}

| #   | Requirement (issue quote) | Status                                   | Evidence                     |
| --- | ------------------------- | ---------------------------------------- | ---------------------------- |
| SC1 | {verbatim requirement}    | {Met/Partial/Missing/Contradicted/Extra} | `{file:line}` — `{verbatim}` |

---

## Recommendation

| # | ID     | Action                      | Alt / Note        |
| - | ------ | --------------------------- | ----------------- |
| 1 | {ID}   | {action, one sentence}      | {alternative}     |
| 2 | {ID}   | {action}                    | —                 |
| 3 | {ID}   | {action}                    | —                 |
