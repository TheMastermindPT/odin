<!-- Read by architectural-review SKILL.md: Step 6 after the verifier returns, Step 7.1 at each layer's read, Step 7.3 at each layer's merge, Step 7.4 before the first triage call, Step 7.5 before the first `store add` and after each one, and Step 7.6 at each tally. Each section holds text moved verbatim from SKILL.md. Do not reword. -->

# Triage and the findings store

## Merge into the layer (Step 7.3)

Pull in the Step 6 verified slop findings whose files belong to this layer. They already carry lens tag, quantified anchor, and Verify status. De-duplicate against 7.2 candidates (a DRY dimension hit and a D-lens hit on the same code are ONE finding — keep the richer one, note both signals). Also pull in any Step 6.5 `IX` compound whose constituents ALL fall in this layer — triage it here as a finding (lens `IX`, carrying its Root cause). Cross-layer `IX` compounds stay deferred to Step 10, where they seed the themes. Apply the standing-decision Suppress check to the 7.2 candidates too.

## Triage options (Step 7.4)

- Batch 2-4 INDEPENDENT candidates per call; sequential when answers depend on each other or blast-radius is `public-API`/`cross-module`.
- **Deletion/dead-abstraction candidates with zero consumers, and shallow (deletion-test) candidates:** ALWAYS include a "Keep as composition primitive / type-narrowing idiom" option — the developer judges abstraction value, not the skill.
- **Durable rejection:** when the developer rejects a finding for a reason that should bind future reviews, offer to record it as a standing decision per the Record section of `references/standing-decisions.md` — never record without that choice.
- **Multi-state return candidates:** include "Convert to {target language's discriminated form}".
- **God-file candidates:** include "Split into `<dir>/` with the proposed decomposition" using the G-lens's named extractable units.

## Finding JSON (Step 7.5)

Build ONE JSON object per finding mapping the template's Finding shape 1:1: `id`, `layer` (the layer number), `lens`, `title`, `evidence` (array of `{path, startLine, endLine, quoted}` — repo-relative paths, verbatim quoted lines per the citation contract), `symbol` (or null), `anchor`, `what`, `why`, `remediation` (`{steps, acceptance, testStrategy, tradeoff}` — use integration-scanner's consumer list for blast radius and (when Wave 2 ran) precedent-locator for the sequence, or `git log --grep` for the target when Wave 2 was skipped), `severity`, `effort`, `blastRadius`, `class`, `entityStage` (the System Model coordinate, or null), `verify`, `status` (verbatim from the chosen option: `accepted` / `rejected` / `deferred` / `withdrawn`), `statusNote` (the chosen option summary), `dependsOn`, `crossCutTag`. Field shapes that bounce when guessed wrong: `evidence[].quoted` is an ARRAY of verbatim lines (one string per source line, never one joined block), `remediation.acceptance` is a string ARRAY, `blastRadius` is an array, `dependsOn` must be present (may be `[]`). **Seam rule for `remediation.steps` and `testStrategy`:** test through the module's existing public interface; one adapter is a hypothetical seam, two adapters make a real one — do not propose a new port/interface for a single implementation unless a named test needs it to substitute that dependency. Optional `mechanizable` (one non-empty line, at most 200 characters, set at add time only): include when a recurring structural finding could become a repo-owned AST rule via `/odin:graduate`. Complete example:

   ```json
   {
     "id": "L0-01", "layer": 0, "lens": "G", "title": "god-file lib/x/service.ts",
     "evidence": [{ "path": "lib/x/service.ts", "startLine": 42, "endLine": 43,
                    "quoted": ["export function planAll() {", "  const rules = loadRules();"] }],
     "symbol": "planAll", "anchor": "1178 LOC = 11.9x median; 41 inbound",
     "what": "Central service accretes planning, validation, and IO.",
     "why": "Three responsibilities share one file; every change rebuilds all consumers.",
     "remediation": { "steps": ["Extract IO into lib/x/io.ts behind a re-export shim."],
                      "acceptance": ["metrics.mjs reports lib/x/service.ts < 3x median"],
                      "testStrategy": "Characterization test before split.",
                      "tradeoff": "Keep as-is — rejected: growth trend." },
     "severity": "High", "effort": "M", "blastRadius": ["cross-module"], "class": "polish",
     "entityStage": "Plan/PERSIST", "verify": "Verified", "status": "accepted",
     "statusNote": "split approved", "dependsOn": [], "crossCutTag": null
   }
   ```

## Verify verdicts (Step 7.5)

   **Apply the Step-6 verify verdict via `store update` — a PERSISTED finding, never a hand-Edit.** The Step-6 initial gate drops undisputed never-persisted Falsified and Resolved candidates and carries Verified, Weakened, Unverifiable, and cross-verify `disputed` candidates (including Claude Falsified/Resolved vs cross Verified/Weakened, with both justifications preserved for Step 7.4 human triage) into Step 7; surviving findings persist at 7.5 with a provisional `verify:"Verified"` + raw severity. After the `store add`, apply each surviving finding's verdict:
   - **Verified** → no update (the provisional stands).
   - **Weakened** → `echo '{"id":"L{X}-{YY}","verify":"Weakened","verifyNote":"<narrower claim>"}' | node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" update --artifact <artifact path> --root .` → severity demotes one tier; the layer re-renders.
   - **Unverifiable** → `echo '{"id":"L{X}-{YY}","verify":"Unverifiable","verifyNote":"<the run that settles it>"}' | node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/store.mjs" update --artifact <artifact path> --root .` → the finding stays active at its severity, and the note carries the settling run.
   - **Resolved → withdrawn** fires, like Falsified below, only on an ALREADY-PERSISTED finding whose fix later landed: `store update {id, verify:"Resolved", verifyNote}` retires it but keeps its drift history, and it never counts as a false positive.
   - **Falsified → withdrawn (retire-not-delete)** fires only on an ALREADY-PERSISTED finding later invalidated — a Step-13 follow-up re-verification or a DR falsification (Slice 8): `store update {id, verify:"Falsified", verifyNote}` flips `status:"withdrawn"`; the record is RETAINED (append-only, emitted as a SARIF suppression by `toSarif`) and still counted in the tally. It is NOT the Step-6 initial gate (those candidates were never stored). Frontmatter verified/weakened/falsified count recording is otherwise unchanged.

## Content-field patches (Step 7.5)

   **`store update` also accepts content-field patches** — the sanctioned way to fix a persisted finding's text or evidence, since hand-Edits inside sentinel regions are forbidden. Pipe `{id, <field>: <new value>, ...}` with any of `title`, `anchor`, `what`, `why`, `evidence`, `remediation`, `severity`, `effort`, `blastRadius`, `class`, `symbol`, `entityStage`, `crossCutTag`, `dependsOn`; each REPLACES the stored value wholesale and the record re-validates like `add` (evidence re-grounds; the fingerprint recomputes when evidence/symbol change; `verify` is optional in a content-only patch). `id`, `layer`, `lens`, and `kind` are immutable — a wrong one means withdraw-and-re-add. Unknown patch keys are a hard error, never silently dropped.

## Applying Step-6 verdicts (Step 6)

Apply: **Falsified -> drop** (ID retired, counted in frontmatter `verification.falsified`). **Resolved -> drop as already fixed** (counted in `verification.resolved`, never as a false positive). **Weakened -> demote one severity tier**, rewrite the evidence to the narrower claim. **Unverifiable -> carry at its severity**, with the settling run in its `verifyNote` (Step 7.5). **Verified -> carry**. Record `verified`/`weakened`/`falsified`/`resolved`/`unverifiable` counts in frontmatter. **Ownership claims**: a Falsified `owner: NONE` is corrected in the `## System Model` section via Edit (the entity gets its real owner) and MUST NOT seed an ownerless-entity theme (Step 10) or a Risk-Rollup promotion (Step 11) — the S lens already dispatched on the stale gate, so its findings answer for themselves at this same gate. Then apply standing-decision suppression per the Suppress section of `references/standing-decisions.md` — every suppressed candidate is recorded, never silently dropped. The surviving, verified slop findings now enter the Interaction Sweep and the per-layer loop alongside the dimension sweep (whose candidates get the same suppression check at 7.3).

## Reading a layer (Step 7.1)

1. **Batch large layers.** A layer not pre-decomposed at Step 3 holding > ~10 files: propose batches by file-name cohesion via `ask_user_question` ("Layer {N}: {count} files. Batches: ...; Approve?"; options Approve / Adjust batches / Promote to sub-layers).
2. **Read files FULLY** (no limit/offset) — the whole layer (or current batch). Selective reads bias findings.
3. **Resolve non-obvious call graphs** with a parallel `codebase-analyzer` when a file's internal structure is not clear from one read.

## Insert checks and rejections (Step 7.5)

   Prose fields (`title`/`anchor`/`what`/`why`/`remediation.*`) are citation-linted at insert: an ambiguous bare-basename cite (`service.ts:3` in a repo with several `service.ts`) is rejected the same way an ambiguous evidence path is — write every prose cite repo-relative from the repository root.

   One `store add` call validates at insert (schema, unique ID, unambiguous evidence paths, content-hash fingerprint) and renders the finding block AND this layer's tally into the sentinel regions. Non-zero exit = rejected: fix the reported field and re-pipe — never bypass with a hand Edit. Maintain frontmatter `unresolved_finding_count` via Edit as before (counters stay Edit-based this iteration).

## Tally (Step 7.6)

Re-render the layer tally from the store — status counts, fired-lens counts (inline code by construction; the backtick discipline is now structural), cross-cut tags introduced/reused, and within-layer dependency edges are ALL derived from the persisted findings.

   Batched layers: run `store render --tally` after each batch (the tally always reflects the full store); the roll-up after all batches is the same command.
