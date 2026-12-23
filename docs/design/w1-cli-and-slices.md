# Wave 1: the `odin` CLI and per-slice files

Goal: reviewers read a few kilobytes about one slice instead of a feature's whole history,
and the deterministic checks run before any reviewer starts. Measured against the
reviewer medians in `docs/baselines/reviewer-durations-2026-11.json`
(slice-verifier 13.8 min, coverage reviewer 12.9 min, code reviewer 8.7 min), with brief
sizes from the `brief` lines in `<git-common-dir>/odin/cycles.jsonl`.

## 1. Layout (new features)

```text
.odin/artifacts/features/<feature-slug>/
  intent.md            outcome, scenarios, non-goals, constraints, decisions,
                       verification obligations (the short authoritative brief)
  slices/<NN>-<id>.md  one slice: its behaviors, `### Test Contract: <id>`,
                       Expected red, `## Developer Context`, `## TDD Evidence (implement)`
  design.md, plan.md   optional, as today
```

- Everything stays under `.odin/artifacts/`, so `validate-artifact.mjs`, the
  validate-on-write hook and `approval.mjs` keep working unchanged in shape.
- `slice-preflight` already reads one file with `--artifact <file> --slice <id>`: a slice
  file is that file. No new contract grammar.
- A slice's contract identity is its file's `content_hash` plus `intent.md`'s, as
  candidate-workflow already defines for referenced contracts.
- Odin has no features in progress, so there is no migration. A flat
  `.odin/artifacts/designs/<name>.md` brief keeps working as before.

## 2. Approvals: keep `approval.mjs` (changed from the earlier plan)

The earlier plan replaced it with `approvals.jsonl`. Reading the code changed that:
`approval.mjs` already keeps one approved copy per file, ordered by its recorded time
(sidecar, else commit; never file time). The 677 KB brief and its 61 copies came from one
growing document per feature, not from the mechanism. With one small file per slice, the
copies are small and the order is already right. A second approval store would be churn
and two sources of truth.

Settled with the Tech Lead on the merits. The deciding point: one feature-wide log with a
running sequence number conflicts, or duplicates numbers, whenever two slices are approved
in parallel worktrees; per-file sidecars never collide.

Changes to `approval.mjs`:
- Approved copies live in `.odin/evidence/<stem>/`, keyed by file name only, so two
  features' `slices/01-s1.md` would collide. A file below `.odin/artifacts/features/` uses
  its feature-relative path instead: `.odin/evidence/features/<slug>/intent/`,
  `.odin/evidence/features/<slug>/slices/<NN>-<id>/`. Flat artifacts keep today's folder.
- `record` writes `file_sha256` (of the LF-normalized copy) into the sidecar; `check`
  verifies it when present, and a mismatch is broken (exit 2).
- `recorded_at` is never earlier than the newest existing copy's plus 1 ms, so two quick
  records can't tie.
- `validate-artifact.mjs` applies its fence rules to the `features` kind too.

## 3. The `odin` CLI

- `bin/odin` (an extension-less JS shim importing `../src/cli.ts`) and `bin/odin.cmd`.
  In Claude Code the plugin's `bin/` is on the Bash tool's PATH; elsewhere
  `pnpm link --global`. Hooks keep `${CLAUDE_PLUGIN_ROOT}` paths.
- Every command prints one JSON envelope and exits 0 (ok), 1 (findings or a question) or
  2 (broken, never 0):

  ```json
  { "contract": 1, "command": "preflight", "status": "ok" | "broken",
    "verdict": "acceptable" | "changes-required" | "uncertain" | "broken",
    "summary": "one line", "data": {}, "diagnostics": [] }
  ```

  `verdict` appears only on commands that judge something. `--schema` prints the
  command's JSON Schema. Source: TypeScript in `src/`, run directly by Node 24, type-checked
  by `tsc`.
- W1 commands:
  - `odin preflight --slice-file <path> --base <rev> --candidate <rev>` wraps
    `slice-preflight.mjs` unchanged: clean → `acceptable`, findings → `changes-required`,
    partial → `uncertain`, broken → `broken`. Its lines go into `data`. W2 makes the helper
    emit JSON itself.
  - `odin accept <slice-file> --commit <sha>` records that the developer accepted a
    built slice (`skills/_shared/acceptance.mjs`); `odin status` shows it.
  - `odin approve check|record <path>` wraps `approval.mjs`: keep → ok, ask → exit 1 with
    the `change:` lines, invalid → exit 1, broken → 2.
  - `odin packet --slice-file <path> --base <rev> --candidate <rev>` (section 4).

## 4. `odin packet`: what a reviewer reads

`odin packet --mode build|intent|candidate --slice-file <path> [--base <rev>]
[--candidate <rev>] [--patch <path>] [--evidence <path>]... [--graph <json>] [--out <path>]`
(`--mode scout` takes `--slice-file`, optional `--base`, `--trigger`, `--seam-fit`, `--do-not-read`, `--for-cross`, and `--out`; passing `--graph` with `--mode scout` is a usage error, exit 2).
An action command (no `verdict`). `data`: `mode`, `feature`, `slice_id`, `packet_bytes`,
`packet_sha256`, `packet_path?`, `sections`, and `rendered`, the exact Markdown every
reviewer receives, byte-identical. Seven sections, in this order:

1. **Identity and bindings:** mode, feature, slice, lane and reasons, the repository path,
   intent and slice paths with their hashes (and approval), referenced contracts; in
   candidate mode the base and candidate revisions and a readable patch (unreadable: broken).
2. **Slice contract:** the slice file's normative body without `## Developer Context`;
   behavior IDs and TDD-exempt count in `sections`.
3. **Intent excerpt:** `intent.md`'s intent, architecture and the decisions the slice
   relies on; never deferred work, Developer Context or other slices. A diagnostic when
   the rendered excerpt exceeds 24 KB (`sections.intent` reports both raw `bytes` and
   `excerpt_bytes`). After the excerpt, a note names what it leaves out: the decisions the
   slice does not cite, by id and short title (at most 20, then a count), and the headings
   of the dropped sections (at most 12, then a count); `sections.intent.left_out` lists
   every id and heading. With `--for-cross` both give ids and counts only, no title or
   heading text. `excerpt_bytes` does not count the note.
4. **Guardrails (idea #1):** the allowed write-set from the slice file; in candidate mode
   the changed files outside it; the CLAUDE.md and guidance files that apply to the touched
   paths, the standing decisions, and the repository's local check scripts. When the
   repository root has a `GLOSSARY.md`, its text too (CRLF read as LF, headings moved
   below the packet's), cut on a line boundary at 200 lines or 16384 bytes with a
   `glossary truncated: kept N of M lines|bytes` note; `sections.guardrails.glossary`
   gives its size (null when there is none). No file: no glossary part, not broken. A
   link to a missing file, a folder or an unreadable file is broken (exit 2).
5. **Known impact (idea #12), labelled "minimum known":** touched files (and diff stats in
   candidate mode), lane signals and hub fan-in from `--graph` (a diagnostic when absent),
   bounded git co-change neighbours, and companion tests.
6. **Evidence and deterministic checks** (candidate mode): the evidence paths and the
   preflight summary. A prior review report passed as evidence is broken (exit 2), so an
   earlier reviewer's conclusions never reach a fresh review.
7. **Developer Context, read last:** after the reviewer has formed its own view.

A section that could not be built says so (`not available: <why>`), never empty.

## 5. Skill changes

- `design`: writes `intent.md` and one slice file per executable slice.
- `implement`: works from a slice file. Before any reviewer, it runs the deterministic
  checks and `odin preflight`; a broken or changes-required preflight stops before the
  reviewers. Reviewers get the packet, not the whole feature.
- `validate`, `revise`, `plan`: follow the layout.
- Prose and contract tests move with the text.

## 6. Done when

- On the next real feature in Odin, each reviewer's `brief_bytes` is a few KB, and their
  medians are compared with the baselines above.
- Tests: the envelope and `--schema` of each command; preflight and approve exit codes and
  verdicts, including broken; two features with the same slice id keep separate approved
  copies; packet sections, including a section that cannot be built; `bin/odin` runs on all
  three OSes; implement runs preflight before reviewers.

## 7. Not in W1

`reprove-red` JSON, `odin doctor`, the fixture zoo, `runners.json` (W2); cross-model review
(W3).
