---
name: graduate
description: "Turn a recurring review finding or defect into either a repo-owned ast-grep ratchet rule (.odin/rules/<id>.yml) with a shrinking baseline or an expiring Defect Memory lesson (.odin/lessons/<id>.md) mirrored in Living Guidance. Never edits product code to fix existing violations."
argument-hint: "<finding fp, review path + finding ID, or defect description>"
allowed-tools: Read, Edit, Write, Bash(*), Glob, Grep, ask_user_question
---

# Graduate

Turn a recurring review finding into a durable guardrail so the same mistake stops repeating across sessions.

Every graduated defect takes exactly one of two tracks:
- **Track A (Mechanical AST rule):** a repo-owned `ast-grep` rule in `.odin/rules/<id>.yml` wired into `odin ratchet`, with a shrinking baseline in `.odin/ratchets.json` and a planted-violation test in `.odin/rules/tests/<id>-test.yml`.
- **Track B (Defect Memory lesson):** a tracked, expiring lesson in `.odin/lessons/<id>.md` mirrored as a narrow `<important if="...">` note in its folder's Living Guidance, verified by `odin lessons check`.

## Hard Rules

- **Never edit product code to fix existing violations.** A new mechanical rule starts with the repository's current violation count as its shrinking baseline; fixing existing hits belongs in normal `/odin:implement` slices.
- **Never write a regex approximation.** Rule files forbid `regex` keys at every depth. If a defect cannot be expressed cleanly with `ast-grep` structural patterns or kinds, say `"no mechanical rule possible: <reason>"` and route to Track B.
- **Never silence rules with inline comments.** `odin ratchet` neutralizes `ast-grep-ignore` comments and rejects top-level `ignores:` and `files:`. Scope comes from `paths` in `.odin/config.json`, and approved path exceptions live in `metadata.odin.allow` with a required reason.
- **Never commit, push, or modify `.odin/config.json` without developer confirmation.**

## Step 1: Ground the Defect

1. Resolve `$ARGUMENTS`:
   - If it names a review or architectural-review artifact (with a finding ID or fingerprint `fp`), read the finding and its `evidence`, `fp`, `driftClass`, and `mechanizable` fields.
   - If it is a plain description or commit SHA, locate the real code pattern in the repository with `Read` / `Grep` and confirm the source commit SHA (or finding fingerprint in hex).
2. Identify the concrete language, affected paths or folder, and why the mistake recurs.
3. Check existing guardrails so you do not duplicate one: inspect `.odin/config.json` (`ratchets[]`), `.odin/rules/`, and run `odin lessons list`.

## Step 2: Choose Track and Confirm

Decide whether Track A or Track B fits:
- **Track A fits** only when ALL of the following hold:
  1. Target language is `TypeScript`, `Tsx`, `JavaScript`, or `Python`.
  2. The defect is detectable purely from syntax/AST structure (`pattern`, `kind`, `all`, `any`, `not`, `has`, `inside`, `precedes`, `follows`, `constraints`, `utils`) with zero `regex` keys and low false-positive noise.
  3. `.odin/config.json` currently has fewer than 15 `rule` entries in `ratchets`.
- **Track B fits** whenever the defect is architectural, semantic, cross-file behavioral, in an unsupported language, or when `ratchets` already holds 15 rule entries. State `"no mechanical rule possible: <concrete reason>"` explicitly.

Check `odin doctor --tools` if choosing Track A so you know whether `ast-grep` is installed locally (missing `ast-grep` leaves `odin ratchet` and `--selftest` `uncertain`; never claim a rule is verified without running `ast-grep`).

Ask the developer via `ask_user_question` before writing any file, stating:
- Chosen track (Track A mechanical rule, or Track B Defect Memory lesson, with reason)
- Proposed short `id` (letters, digits, `.`, `_`, `-`, max 64 chars, starting with a letter or digit, unique case-insensitively)
- Target `paths` (Track A) or `folder` and `expires` date (Track B; default `created + 90 days`, max 365 days)
- Whether this graduates an existing active lesson in `.odin/lessons/` (Track A only)

Stop if the developer declines or wants to adjust the scope.

## Step 3A: Author a Mechanical Rule (Track A)

1. **Write `.odin/rules/<id>.yml` as JSON-formatted YAML** (valid JSON is valid YAML for `ast-grep`, and Odin parses it fail-closed with zero dependencies):
   - Required top keys: `id` (must exactly equal the ratchet `id`), `language` (`TypeScript`, `Tsx`, `JavaScript`, or `Python`), `rule` (AST rule object, no `regex` key anywhere at any depth), and `metadata.odin`.
   - Optional top keys: `constraints`, `utils`, `message`, `note`, `severity` (`hint`, `info`, `warning`, or `error`; never `off`).
   - Forbidden top keys: `files`, `ignores`, and any unknown key.
   - Required `metadata.odin` keys:
     - `why`: one non-empty line explaining the invariant
     - `source`: commit SHA or finding fingerprint (`fp:<hex>` or `<hex>`, 7 to 64 hex chars)
     - `created`: `YYYY-MM-DD`
     - Optional `allow`: array of `{ "path": "<repo-relative glob>", "reason": "<one non-empty line>" }`
2. **Write the planted-violation selftest** in plain YAML at `.odin/rules/tests/<id>-test.yml`:
   - Set `id: <id>` matching the rule `id`.
   - Include concrete `valid:` snippets (must NOT match) and `invalid:` snippets (MUST match, covering the real defect shape).
3. **Register the ratchet entry** in `.odin/config.json` under `ratchets` (preserving every existing key; in a linked worktree without its own config, edit the main checkout's file and run `odin ratchet --update` there):
   `{ "id": "<id>", "rule": ".odin/rules/<id>.yml", "paths": ["<globs>"] }` (omit `paths` to default to `["**"]`, narrowed by the rule's language).
4. **Verify red-then-green with `odin ratchet --selftest`:**
   - First confirm the selftest fails when the rule does not catch the planted `invalid:` case (for example, test a deliberately empty or narrower matcher before finalizing the real rule, or verify a negative control), observing `verdict: "changes-required"` (`FAIL <id>`).
   - Then write the final rule and run `odin ratchet --selftest`, confirming `verdict: "acceptable"` (`PASS <id>`).
   - If `ast-grep` is absent (`verdict: "uncertain"` with `unavailable: ast-grep`), stop and report honestly; never claim selftest proof without running `ast-grep`.
   - If `--selftest` returns `status: "broken"`, fix the reported rule or test defect before proceeding.
5. **Baseline capture:**
   - `odin ratchet` counts blobs committed at `HEAD` (and reads the rule file from `HEAD`). Tell the developer that once `.odin/config.json` and `.odin/rules/<id>.yml` are committed, running `odin ratchet --update` records the current violation count as the shrinking baseline in `.odin/ratchets.json` (never raise an existing ratchet baseline without explicit `--allow-increase <id> --reason "<why>"`).
6. **If upgrading an existing lesson:**
   - Update `.odin/lessons/<lesson-id>.md` frontmatter to `status: graduated` and `graduated_to: <id>`, remove its `<important if>` block from the folder's guidance file, and run `odin lessons check` to verify everything stays clean.

## Step 3B: Author a Defect Memory Lesson (Track B)

1. **Write `.odin/lessons/<id>.md`** with strict single-line frontmatter (no duplicate keys, no unknown fields, no symlinks on `.odin/lessons/` or lesson files):
   ```markdown
   ---
   id: <id>
   rule: <one-line actionable rule>
   folder: <"." or repo-relative folder path>
   why: <one-line reason>
   source: <commit SHA or fp:<hex>>
   created: <YYYY-MM-DD>
   expires: <YYYY-MM-DD, default created + 90 days, max 365 days>
   status: active
   ---

   <Short explanation of the recurring defect and the safe pattern to use instead.>
   ```
2. **Mirror into Living Guidance** following `/odin:annotate` rules:
   - Resolve the guidance file from `.odin/config.json` `guidance.mode`:
     - `inline` (default): `<folder>/AGENTS.md` (or root `AGENTS.md` when `folder` is `.`).
     - `shadow`: `.odin/guidance/<folder>/architecture.md` (or `.odin/guidance/architecture.md` when `folder` is `.`).
   - In-repo guidance symlinks (such as root `AGENTS.md` linked to `CLAUDE.md`) are followed; stop if any link dangles, loops, or leaves the repository.
   - If the folder has no guidance file yet, ask the developer via `ask_user_question` whether to create a minimal guide now (plus a 1-line `@AGENTS.md` `CLAUDE.md` shim in `inline` mode) or run `/odin:annotate` first.
   - Append a narrow conditional block containing the exact lesson marker inside a closed `<important if="...">` block (never broad triggers like `"writing code"`):
     ```markdown
     <important if="<narrow action trigger>">
     <!-- odin-lesson: <id> -->
     <Concise actionable rule and safe alternative.>
     </important>
     ```
   - Never inflate unconditional content past 100 non-blank lines in subfolder guides.
3. **Verify with `odin lessons check`:**
   - Confirm `verdict: "acceptable"` (exit 0).
   - Fix any `broken` or `changes-required` finding (missing marker, unclosed `<important if>` tag, bad date) and re-run.
   - If an existing subfolder guide exceeds 100 non-conditional lines (`verdict: "uncertain"`), report the exact line count and offer to trim unconditional lines rather than hiding general guidance inside broad `<important if>` blocks.

## Step 4: Report

Present a concise summary:
- Track taken (Track A mechanical rule or Track B Defect Memory lesson) and files created or updated.
- Exact command outcomes (`odin ratchet --selftest`, `odin lessons check`, and whether `odin ratchet --update` is pending commit).
- Team-mode tracking reminder: if `.gitignore` ignores `.odin/rules/` or `.odin/lessons/`, note that `/odin:init` (team profile) tracks both cleanly.
- Confirm that zero product files were edited and nothing was committed.
