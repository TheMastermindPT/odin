# Changelog

All notable changes to Odin are documented in this file.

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
