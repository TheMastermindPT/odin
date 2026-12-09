# Changelog

All notable changes to Odin are documented in this file.

## [Unreleased]

### Added

- **External PR review bot hygiene and attribution (Phase 1A):** add advisory `.odin/` bot-ignore hygiene checks (Greptile `ignorePatterns` and CodeRabbit `path_filters`) in `odin doctor` when `.odin/` files are tracked, and support `external:<author>` deep-review findings (`lens: "E"`) with `claim-verifier`-rejected claims counted in the denominator and mechanical `unique_catches` reporting in `odin stats`.
- **External PR review bot triage and `/steward` bridge (Phase 1B):** add deterministic `pr-threads.mjs` helper and `/odin:deep-review --pr <N>` triage (`references/pr-triage.md`) reading GraphQL `reviewThreads`, PR review bodies, and bot overflow comments as untrusted input routed through `claim-verifier` and red-first fixes, point `/odin:pr` to it for open threads, and add a `.claude/skills/steward/SKILL.md` bridge enforcing Odin's verification and no-merge rules.
- **Graduate-to-Rule and Defect Memory (`/odin:graduate`):**
  - Mechanical AST rules in `odin ratchet`: new `{ id, rule, paths? }` ratchet entries validated fail-closed as JSON-formatted YAML (TypeScript, Tsx, JavaScript, Python; no `regex` keys anywhere; required `metadata.odin` header; reason-required `metadata.odin.allow` suppressions; cap of 15 rules running in one `ast-grep` scan over committed `HEAD` blobs via flat temp export with `ast-grep-ignore` neutralization; Evidence Card rule-change detection; `odin ratchet --selftest` for planted-violation rule tests).
  - Defect Memory in `.odin/lessons/<id>.md` and the new 23rd CLI command `odin lessons check|list`: required expiry dates (default 90 days, max 365 days), `<important if>` Living Guidance marker verification (`<!-- odin-lesson: <id> -->`) in both `inline` and `shadow` modes, mechanical 100-line non-conditional budget checks on subfolder guides, and `graduated_to` rule-ratchet cross-checking.
  - Optional one-line `mechanizable` field on review findings in `store.mjs` and graduation prompts in `/odin:deep-review` and `/odin:architectural-review`.
  - Team-mode `.gitignore` tracking for `.odin/rules/` and `.odin/lessons/` in `odin init` and `/odin:init`.
- **Explicit test-support overlay in `odin reprove-red` (#6):** add repeatable `--support <path>` to overlay named, commit-changed test-support modules (for both Python and JS/TS runs, refusing production files, untouched files, symlinks, submodules, deleted entries, and repo-escaping paths as `broken`), reporting every overlaid file via `support:` and `data.support_overlaid` for TDD audit review.

### Changed

- **Deep-review boundary-pair scaling and citation parsing:** group multiple anchors per file pair before applying the boundary-pairs cap, add Python import parsing for boundary `call` pairs in `boundary-pairs.mjs`, and strip unmatched leading parentheses from parenthesized citations in `citation-grammar.mjs` without breaking route-group paths.
- **Trim `skills/architectural-review/SKILL.md` under 24 KB and add three deterministic speedups:** move remaining detailed prose verbatim into companion references, define the cross-model trigger once, empty `KNOWN_OVER_LIMIT` in `skill-sizes.mjs`, read `triage-and-store.md` once per review instead of per layer/batch, add deterministic `store.mjs prior --target <t>` lookup (failing closed on corrupt frontmatter), and teach `warrant.mjs` to count `--knip` JSON dead exports/types, auto-read `file_count`/`target`, and emit `wave1Run`/`wave1Skip`.
- Set effort to medium for the seven Claude Opus review and verification agents (artifact-code-reviewer, artifact-coverage-reviewer, slice-verifier, diff-analyst, integration-scanner, lens-analyst, and claim-verifier), and allow medium effort with opus silently in validate-agent-model.
- **Relaxed `seam_fit` defaults (`odin seam-fit`):** raise default spread thresholds to `max_areas: 3` and `max_modules: 6`, exclude test paths from area counts (reported in `data.test_paths`), and clarify in `/odin:design` that a `seam-fit` trip only asks about a prep refactor slice without forcing a cohesive slice to split.
- **Zero-blocker candidate review follow-up cap (`artifact-review-dispatch.md`, `candidate-workflow.md`, `validate/SKILL.md`):** default triage on a 0-blocker candidate round to `deferred` or `residual` (developer-confirmed) and cap any opted-in concern or test follow-up to 1 targeted pass instead of cascading into multiple full-panel rounds.
- **Intent excerpt size budget (`odin packet`):** measure the rendered `intent.md` excerpt (excluding `Developer Context` and other omitted sections) against a 24 KB threshold instead of warning on raw file size over 16 KB, exposing both `bytes` and `excerpt_bytes` in `sections.intent`.
- **Split `skills/_shared/candidate-workflow.md` under 24 KB:** move command details, Wayfinder and Living Guidance specs, brief and approval mechanics, and packet, preflight, and integration schemas verbatim into four companion references (`odin-commands.md`, `maps-and-guidance.md`, `briefs-and-approvals.md`, and `review-and-integration.md`), guarded by a 24 KB core size test, a verbatim-move proof test, and `section-hashes.mjs` baselines.

### Fixed

- **Ratchet line-separator rejection and eval-harness guards (#2):** reject Unicode line and paragraph separators (`U+2028`, `U+2029`) in ratchet raise reasons, run collection-level duplicate-trial and mixed-SHA validators in `compare-evals.mjs --should-stop`, and prevent collision-disambiguated case labels from colliding with singleton labels in `compare-evals.mjs`.
- **Cross-worktree review discovery in `odin stats` (#8):** scan `.odin/` folders across linked git worktrees (deduplicating identical shared review files across worktrees) so running `odin stats` from the main checkout includes `review_yield` and `mechanism_scout.triage` from active linked worktrees.
- **Ignore non-Odin `SubagentStop` events with no `agent_type` (#9):** skip writing `agent-done` cycle-log rows when `SubagentStop` carries no `agent_type`, and ignore legacy unmatched `agent: null` `agent-done` rows when counting `agents.finishes_without_start` in `cycle-timing.mjs` and `odin stats`.
- **Un-overlaid test-support imports in `odin reprove-red` (#11):** do not classify missing modules or symbols from changed test-support files left at base (`not overlaid`) as `red (import)` / `acceptable` in Python (`import-red.mjs`) or JS/TS (`js-import-red.mjs`), emitting a `load-error:` pointing to `--support <path>` when overlayable (or explaining the `src/` restriction).
- **Guard and `reprove-red` security hardening:** fail closed on Bash backslash-newline continuations before heredoc bodies in `hooks/_secret-read-targets.mjs`, bound `moveFrom` to header words so a later RUN heredoc's `cd` does not retro-mark an earlier completed sink body, reject base symlink parent folders (and prevent leaf-symlink overwrite) during `reprove-red` scratch overlays, and reject `--link` folders that overlap overlaid `--support` or test paths.
- **Secret-read guard heredoc parsing (`hooks/guard-secret-reads.mjs`):** parse top-level Bash heredoc bodies with isolated quote state, closing an apostrophe quote-swallowing bypass inside heredoc bodies (where a quote in a heredoc hid a later `cat .env`) and stopping false-positive denials on non-existent literal tokens like `player.key` written through top-level `cat` or `tee` data sinks while keeping interpreter, compound, and piped heredocs strictly guarded.
- **Per-command CLI help (`odin <command> --help` / `-h`):** handle single-argument `--help` and `-h` centrally (plus `odin help <command>`) instead of failing with `broken: unknown option: --help`, without intercepting `--help` flags passed after `--`.
- **Mixed-language commits in `odin reprove-red` (#3):** derive the runner language from `--test` or the new `--language python|other` option and split mixed whole-file calls in `odin preflight`, reporting skipped other-language tests explicitly instead of refusing mixed Python and JS/TS commits.
- **Whole-file JS/TS load errors in `odin reprove-red` (#1):** classify non-import load failures such as `SyntaxError` in whole-file runs (including alongside a valid import red, under `--repeat`, and on refactor pins) as `failed-to-load` (`changes-required`, exit 1) instead of `acceptable`.
- **Silent test-helper omission in JS/TS `odin reprove-red` runs (#6):** report changed JS/TS helpers under non-`src/` test trees (such as `tests/helpers.ts`, outside `__mocks__/`) via `not overlaid:` diagnostics instead of leaving them at base silently.

## [0.2.0] - 2026-12-06

Initial public release of Odin for Claude Code (Windows, macOS, and Linux; zero npm runtime dependencies; 4,900+ automated tests).

### Highlights

- **20 composable slash workflows** covering discovery, research, option exploration, slice-by-slice design and TDD implementation, root-cause debugging (`/odin:diagnose`), multi-lens code and architectural reviews, PR assembly, Wayfinder effort maps, and Living Guidance (`/odin:annotate`).
- **20 mechanically read-only specialist subagents** with adversarial claim verification (`claim-verifier`), intent-mode situation sweeps (`artifact-coverage-reviewer`), and model tier aliases as a quality floor (overridable via `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`).
- **22 standalone `odin` CLI commands (`bin/odin`, `bin/odin.cmd`)** emitting strict JSON envelopes with `--schema` support:
  - Onboarding and hygiene: `odin init`, `odin doctor` (`--tools`), `odin config --schema`, `odin clean`, `odin status` (`--all`, `--brief`), `odin stats`.
  - Slice proof and design contracts: `odin approve`, `odin preflight`, `odin reprove-red` (with `--repeat 2`, JS/TS import-red handling, Python editable-install guards, and `-- <cmd>` escape hatch), `odin packet`, `odin glossary`, `odin seam-fit`, `odin decide`.
  - Quality, security, and release gates: `odin scan` (offline secret, personal-path, and lockfile-drift scanner with zero value echoing and opt-in `--audit`), `odin evidence` (machine-verified PR Evidence Cards with optional CI re-verification), `odin surface`, `odin ratchet`, `odin migrations`.
  - Planning and opt-in cross-model review: `odin map`, `odin import-map`, `odin board`, `odin cross` (`packet`, `schema`, `run`, `ingest`).
- **Fail-closed safety hooks (`hooks/hooks.json`):** read-only reviewer enforcement, secret-file read guard, outward-action approval gate (`git push`, branch/worktree creation, GitHub writes, cross-model sends, git-folder writes, commits on unapproved branches), and opt-in shadow guidance injection.
- **Public eval harness and self-contained fixtures** under `evals/` that run with no external checkouts or archive history (optional private eval packs remain supported separately via `ODIN_EVAL_PACK`).
