<!-- Read by deep-review SKILL.md BEFORE the dispatch message that sends each agent: Step 2 (Precedents), Step 3 (Quality and Security lenses), Step 4b (Interaction Sweep), Step 6 (claim-verifier). Each section holds a dispatch prompt moved verbatim from SKILL.md: send the fenced block byte-for-byte, substituting only its placeholders. Do not reword. -->

# Core dispatch prompts

## Precedents lens (Step 2)

**Precedents lens** (`precedent-locator`):
  ```
  Code review of {scope}. Read `{changed_files_manifest}` and use its `changedFiles` list.
  Find similar past changes touching those files or nearby. Per precedent: commit hash, blast radius, follow-up fixes within 30 days, one-sentence takeaway. Distil composite lessons.
  ```

## Shared context in files (Step 3)

**Shared context in files**: when the Discovery Map plus the lens block is over 8 KB, write each once to a file in the scratchpad, byte-identical. Each prompt then holds those file paths and a "Read these files first" line instead of the text. Isolation is unchanged: every agent reads the same bytes, and nothing in the files is per-agent.

## Why Wave-2 isolation is load-bearing (Step 3)

**Why this is load-bearing**: summary context induces *narrativisation* — the agent treats the preamble as "the orchestrator already framed the findings, I just classify them" instead of independently reading the patch file. Observed failure signatures when this is violated: Quality drops from ~40 tool calls / 3M tokens / 500s to ~5-15 tool calls / 300k tokens / 100-200s, and returns hallucinated findings (invented statuses, mis-cited line numbers, claims that files are "missing from patch" when they are in fact present).

## Quality and Security lenses (Step 3)

**Quality lens** (`diff-analyst`) — **file-oriented**. Before dispatching: Read `references/quality-surfaces.md`, strip its leading `<!-- -->` comment, and substitute the remainder for the `{{QUALITY_SURFACES}}` line below — the dispatched prompt must carry the full 15-surface block verbatim, never the placeholder:
  ```
  Analyse changes file by file. For each file in this shard patch, read its diff region (the patch has `-U30`, or `-U10` only when size-bounded), form a mental model of the file and its change, then apply the 15 surfaces below. Cite `file:line` with verbatim line text for every finding. Omit findings not traceable to a diff-touched change. No severity.

  **File order strategy**: prioritise by role tag — `[boundary]` files first (security-sensitive), then `[persistence]` (durable-state surfaces), then `[hub]` (blast-radius amplifiers), then `[code]`, then `[config]`, then `[test]` last. Within the same tag, prioritise files with the largest diffs.

  **Per file**, emit the standard per-file block: heading `### file/path.ext` + ONE pipe-row table (`file:line | verbatim | surface-id | note`) holding every row for that file — rows only for surfaces that APPLY to that file's changes. A surface may be flagged across multiple files — report the evidence where it lives, and rely on cross-layer surfaces (8, 9) to tie them together.

  {{QUALITY_SURFACES}}

  **Companion candidates**: when the Discovery Map carries a `Companion candidates` row, check each — is this change incomplete without touching its historical partner (mirror table, registry, migration, doc, test)? Open the companion and emit a row (surface 8 or 9) ONLY when its content shows the concrete gap; a co-change statistic alone is never a finding.

  **Economising Reads**: issue a `Read` only when (a) you need a file outside this shard or (b) the changed function is longer than the bounded patch context. Never re-Read a file just to re-orient.

  **Mechanizable tag (optional):** if a finding represents a recurring structural defect checkable by an AST pattern (no regex), end its note with `mechanizable: <one-line check, <= 200 chars>`. Omit when semantic or one-off.
  ```

**Security lens** (`diff-analyst`) — **file-oriented**. Before dispatching: Read `references/security-sinks.md`, strip its leading `<!-- -->` comment, and substitute the remainder for the `{{SECURITY_SINKS}}` line below — the dispatched prompt must carry the full sink-class catalog + do-NOT-report list verbatim, never the placeholder:
  ```
  Analyse each changed file in this shard patch as a whole, looking for the sink classes below. Start from successful AST/Opengrep rows in the Discovery Map; they are candidates until you trace source-to-sink reachability. For uncovered sink classes, inspect this shard patch directly. For each hit emit a row with the verbatim line; the note carries `confidence: N/10` plus the other endpoint of the trace. Drop confidence below 8. Cross-reference auth-boundary crossings and inbound refs. Never emit an untraced static-analysis candidate.

  **Sink detection hierarchy:** successful ast-grep rows (structural precision) ▶ successful Opengrep rows (recall) ▶ patch inspection (fallback). Use only rows present in the Discovery Map; an unavailable gate leaves the class to this lens.

  **File order strategy**: `[boundary]` files first (direct source→sink exposure); then `[persistence]` (query injection, unsafe deserialization); then `[code]` (command exec, SSRF, explicit-trust rendering); then `[hub]` / `[config]`; skip `[test]` unless a test helper touches a sink.

  IN-SCOPE RULE: only report findings whose sink line is inside a changed file's diff region (add/modify/adjacent-context rewrite). Pre-existing sinks in files the diff did not change are out of scope, UNLESS the diff changes how data flows TO the sink (e.g. new user-controlled source routed to an untouched sink) — then cite both locations. When in doubt, trace data flow from Discovery Map boundary crossings through the changed files.

  {{SECURITY_SINKS}}

  Name the sink class and the matched idiom. Evidence only. No CVE lookups.

  If a verified sink pattern is structurally checkable by an AST pattern (no regex), end its note with `mechanizable: <one-line check, <= 200 chars>`.
  ```

## Interaction Sweep (Step 4b)

  ```
  Target: {scope} (deep-review — no layer table)

  Finding set — CANDIDATE tier (Wave-2 lens rows, not yet verified; ground each compound's OWN evidence by re-reading the cited code):
  {every Quality row as: Q<n> | Q | file:line | `verbatim` | (severity unassigned) | note}
  {every Security row as: S<n> | S | file:line | `verbatim` | (severity unassigned) | note}
  Predicate-set coherence rows (verbatim from Quality's table — full Step 4a output is NOT required and is NOT awaited): {verbatim | "not applicable"}
  Precedents: {verbatim if Wave-1 finished; else "deferred to Step 5"}

  Additional compound kinds (admissible Kind values; group by shared entity, state machine, workflow, data-flow path, API boundary, background process, or producer-consumer contract):
  - stuck-state — unreachable, stuck, or non-terminal states across the constituents' files,
  - inert-recovery — a retry/reprocess mechanism made inert by another constituent's behavior,
  - duplicate-processing — idempotency gaps from ordering or missing guards,
  - guard-invalidation — a guard in one layer invalidating transitions in another,
  - stranded-state — state X reachable via one conditional but every conditional operating on this entity elsewhere excludes X,
  - false-promise — a matching branch whose consumer excludes this entity's source/type/state,
  - co-tenant-filter-gap — a shared discriminator filter where a new or terminal value the diff touches falls through every consumer's filter.
  (Contradictory assumptions between components map to your built-in contradictory-design; masking/amplifying/permanently-triggering maps to masking.)

  For compounds involving ordering/races/concurrency across processes or handlers, the Why-it-compounds sentence must name the ordering primitive that would prevent the race (distributed lock, exclusive-key wrapper, ordered partition, transaction, idempotency key, etc.) and explain why it does NOT apply here. Drop the compound if the primitive exists in the diff or nearby and your argument against it is speculative.
  ```

  The sweeper returns `IX-<n>` blocks; Step 5 adopts each as finding `I<n>` (ordinal preserved) and maps its Aggregate severity High → 🔴, Med → 🟡 (Low: fold into a constituent's evidence or keep 🟡 when independently actionable — Interaction findings carry no 🔵/💭 per `references/severity-model.md`). An interaction finding (`I<n>`) that comes back Weakened at 🟡 is demoted to 🔵 suggestion: the one exception to its no-🔵 rule.

  **Side-claims (both modes).** A new defect claim in the sweeper's reply outside an `IX` block (a side-claim) is never dropped: for example a constituent it re-read and found worse, or a defect it saw but could not pair. Give it the next `I<n>` ordinal, keep its citation as the sweeper wrote it, and pass it to Step 6's `claim-verifier` as a candidate at 🟡. Only a Verified, Weakened or Unverifiable side-claim reaches the artifact.

## Claim verifier (Step 6)

This catches two classes of error the lenses cannot self-detect: (a) *confident assertions* the agent never opened a file to confirm, and (b) *rationalisations* ("intentional-by-design", "pre-existing", "not a real deadlock") that contradict what the code does. Lens agents reason from the patch; the verifier reasons from the file.

  ```
  Verify each finding below against the actual repository state. You have Read access to the whole tree.

  Findings (verbatim from Step 5):
  {paste the full reconciled severity map — each finding with its file:line citation, verbatim line quote per the citation contract, and severity tier}

  For EACH finding:
  1. `grep -n` the verbatim quote in the cited file. Absent → Falsified. Present at a different line → rewrite the citation to the actual line, then continue. Present at cited line → continue.
  2. If the finding makes a claim about behavior reachable elsewhere (consumer filters, dispatch registrations, peer aggregates, upstream guards, downstream sinks), Read those referenced files too. Do NOT trust the patch-only view.
  3. If the finding claims a state is "stranded" / a predicate is "false-promise" / a precondition is "missing" — construct a concrete 2–3 line reproducer trace: "caller at A:L invokes B:L with entity in state X; guard at C:L rejects; exit path would require D which the code does not provide." If you cannot construct it, the finding is Weakened.
  4. If the finding was marked `resolved-by: <hash>` in Step 5, Read the resolving commit's changes on the reviewed branch (via `git show <hash> -- <file>`) and confirm the resolution is actually present at TIP. Present → Resolved.
  5. If the finding says a test misses something, name the wrong implementation it implies and read the assertions of the tests in scope: does any of them fail on it?

  Return ONE tag per finding — output format:

    FINDING <id> | <tag> | <one-sentence justification citing a file:line>

  Tags:
  - Verified — quote matches, claim is reproducible against the actual code, no contradiction found
  - Weakened — claim is partially true but narrower than stated (severity should drop one tier), OR it relies on a consumer-side assumption that the actual consumer does not make
  - Falsified — quote does not match, OR the claimed behavior is contradicted by code the lens did not read (peer site, upstream guard, existing handler)
  - Resolved — the defect was real and its fix is already present at TIP (a confirmed `resolved-by:` hash, or the cited code already changed)
  - Unverifiable — after a trace was attempted, reading cannot settle the claim (runtime timing, load, rendering, environment); the justification names the run that would settle it

  Be explicit about contradictions. If finding A says "intentional by design" and finding B says "stranded state" about the same entity, mark the one whose claim the code does NOT support as Falsified and cite the contradicting line.

  Citation contract applies to every justification. No recommendations. No new findings.
  ```
