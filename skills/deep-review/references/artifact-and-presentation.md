<!-- Read by deep-review SKILL.md at Steps 6 to 8, at the pointer that names each section. Content moved verbatim from SKILL.md; apply as written, do not reword. -->

# Artifact rules

## Carrying verifier results (Step 6)

Verified, Weakened and Unverifiable findings remain active. Falsified and Resolved findings remain in the store with their `verify` value and `status:"withdrawn"`; rendering omits them from the body but preserves the audit counts, and only Falsified counts as a false positive. Set review metadata to `status: ready` and `review_status: complete`; `merge_status` is derived from remaining critical + important findings.

## Metadata (Step 7.1)

   - Filename: `.odin/artifacts/reviews/<slug>_<scope-kebab>.md` — `<slug>` is the second tab-separated field on line 1 of the Metadata block in `SKILL.md`.
   - In a linked worktree, write it in that worktree: `odin next` also finds it there when the feature is in the main checkout. A review whose frontmatter cannot be read, or has no `branch:`, stops `odin next` until it is fixed.
   - `repository:` ← `repo:` label; `branch:` / `commit:` ← matching labels (fallbacks `no-branch` / `no-commit` already substituted).
   - `date:` ← `<iso>` (first tab-separated field on line 1 of the Metadata block in `SKILL.md`, offset verbatim).
   - Reviewer: `author:` from the Metadata block (fallback: `unknown`).

## Citation gate fixes (Step 7.6)

For each ambiguous basename in a finding, update its repo-relative evidence path through `store update`; for one in a trailing section (Reconciliation Notes, Impact, ...), pipe the full corrected sections array through `store update --sections --artifact <review.md> < {"sections":[...]}`.

## Finding IDs, annotations and section rules (Step 7)

**Finding IDs**: lens-prefix + ordinal, stable across severity moves. `I` = interaction, `Q` = quality, `S` = security, `G` = gap. Ordinals never renumber — if a finding is dropped by Step 6, its ID is retired, not reused.

**Title-line annotations** (appear in square brackets on the finding's title line, point-of-demand for reconciliation facts):
- `[precedent-weighted]` — severity bumped by Step 5's precedent follow-up weighting.
- `[cascade: <kind>]` — severity set by Step 5's cascade-detection triple (`stranded-state`, `duplicate-processing`, `contradictory-predicate-deadlock`).
- `[subsumed-by <ID>]` — root-cause subsumed by another finding but kept because its specific evidence is independently actionable. It stays in the severity counts and its section, but leaves `blockers_count` and Top Blockers when its parent chain reaches an active 🔴 or 🟡 finding that is not itself subsumed; a missing, withdrawn, 🔵 or 💭 parent, a self-reference or a cycle keeps it a blocker.
- `[advisory]` — surface 15 (simpler design); capped at 🔵/💭, never counts toward `merge_status`, and the store rejects it at a higher tier.
- **Optional `mechanizable` field on store records:** when a reviewer flags a recurring structural check, persist it on the `add-many` JSON object as `"mechanizable": "<one non-empty line, <= 200 chars>"` (set at add time only; multi-line values are rejected by `store.mjs`).

**Section-omission rules**: omit entirely (no empty placeholders) when —
- `## 💭 Discussion` — no 💭 findings.
- `## Pattern Analysis` — never omitted silently when there was no pair: with `peers=on` and no peer-mirror pair, the section is one line, `No code peers — <PeerStatus reason>`, so a skipped peer check never reads as a clean one. Omit it when peer-mirror was off (the Reconciliation Notes line already says so).
- `## Impact` — integration-scanner returned no inbound refs to changed files.
- `## Precedents` — precedent-locator returned no precedents.
- `## Spec Conformance` is NEVER omitted: it always carries its status line (§Spec Conformance in `references/gated-prompts.md`), and its rows are unranked — they never become findings.

**What is NOT emitted to the artifact**: verification outcomes in prose (frontmatter `verification` string is the only channel), dispatch path / tool failures (skill trace, not review content), `last_updated` / `last_updated_by` (git mtime + git author carry this for a write-once artifact).

**Template shape**: `templates/review.md` (house pattern per `.odin/guidance/skills/architecture.md:66` — `templates/` subfolder, runtime-read, never inlined) is the byte-shape reference `renderReview` matches — the store now PRODUCES this shape rather than a hand fill-and-strip. `renderReview` emits the frontmatter, the post-heading summary line, the Legend, Top Blockers, and the per-tier severity sections (degrade-per-tier finding blocks); the section-omission rules are intrinsic to it (a tier/section with no findings is not emitted). The trailing analysis sections (Pattern/Impact/Precedents/Recommendation) ride the envelope's `review.sections` (pre-rendered by this skill, with the same omission rules applied) and are appended verbatim.

## Why Q and S IDs are assigned at Step 3

These are the stable lens-prefix ordinals Step 7's ID contract requires — assigning them here (not at Step 5) gives Wave-3's interaction sweep real constituent IDs to reference, and Step 5/6 a stable handle per finding.

## Fix-round count (Step 8)

Before presenting, count the fix commits on the branch since the last slice commit: the commits carrying a `Review:` trailer. Run `git log --format='%(trailers:key=Review,valueonly)' <range> --first-parent`, with `<last slice commit>..<reviewed tip>` as the range (quoted as shown, for bash and PowerShell; cmd.exe does not treat single quotes as quotes): each commit that prints a value is one fix round; a slice commit prints an empty line. Implement writes that trailer on every fix commit and never on a slice commit. A count command that fails is broken: stop and ask the developer with `ask_user_question`, and never read it as 0 rounds. With 1 or more fix rounds already made and the review still `Merge: blocked`, present the Fix step as the stop in `SKILL.md` Step 8, not as a new round.
