---
date: {ISO timestamp from Metadata}
author: {author from Metadata}
commit: {commit from Metadata}
branch: {branch from Metadata}
repository: {repository from Metadata}
topic: "{the symptom in one line}"
tags: [diagnosis, {components}]
status: {ready | in-progress on an unresolved stop}
exit: {fix-now | implement | escalate | stop}
parent: "{the feature's intent.md, for a feature's diagnosis.md; drop this line otherwise}"
last_updated: {same timestamp as date}
last_updated_by: {author from Metadata}
---

# Diagnosis: {topic}

## Repro

- Mode: {reproduced | unreproduced, attempts below | static analysis only — repro skipped by developer}
- Command and input: {exact command and input, secrets as <REDACTED>}
- Observed: {error or metric}, exit code {code}
- {Flaky: failure rate over N runs. Performance: harness, samples, median and p95 against the baseline.}
- Start state: {`git status --porcelain` summary, or clean}

Signal lines only, at most 10, in a `text` fence.

## Hypotheses

| # | Hypothesis (`file:line`) | Falsifier | Result |
| --- | --- | --- | --- |
| H1 | {cause} | {observation that would prove it wrong} | {falsified: what was observed / proven / unproven hypothesis} |

## Root Cause

One entry per proven cause:

- {`file:line`} — {the cause}. Evidence: {the probe and what it showed}.

## Fix

- Minimal fix: {files and the change, in one or two sentences}
- Regression test: {path and name, or `no test seam`, or test/fixture-only fix (no production change)}; red: {observed failure}; green: {after the fix, or pending}
- Lane: {lane.mjs output before and after the edit, reasons and diagnostics}
- Exit: {the option the developer chose, and why}
