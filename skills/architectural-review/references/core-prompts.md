<!-- Read by architectural-review SKILL.md BEFORE the dispatch message that sends each agent: Step 2.7 (entity-mapper), Step 5b (Wave-1 lenses), Step 5b2 (Wave-1 sweeper), Step 6 (claim-verifier), Step 6.5 (interaction-sweeper). Each section holds a dispatch prompt moved verbatim from SKILL.md: send it byte-for-byte, substituting only its placeholders. Do not reword. -->

# Core dispatch prompts

## Entity-mapper prompt (Step 2.7)

   **Agent — entity-mapper:** "Target: `{target}`. Style: `auto` (detect per entity — use event/CQRS/pipeline/hex signal when present; fall back to CRUD). Build the top-down System Model. Seeds — ripple-groups (`co-change-groups` rows from metrics): {paste rows}. Write-site counts (the `write-sites-semantic` rows when semantic.mjs ran clean — type-resolved, incl. imported/aliased table names — plus the regex `write-sites` rows when the warrant reports `semantic: ran-partial`, else the regex `write-sites` rows alone: table/RPC -> writers=N + files): {paste rows}. Type seeds: the db row-type file(s) (e.g. `lib/db/types.ts`) and domain contracts (`lib/<domain>/*-contracts.ts`). Declared-model seeds (only when Step 2.2 ingested a LikeC4 model): the declared elements mapped to this target and their relationships — treat them as CLAIMS to verify against code, never as truth; note where the code diverges. Domain glossary (from Step 2.5 `odin glossary`): when `built`, paste the glossary text as canonical domain vocabulary — prefer its names when naming entities backed by code/type/contract seeds and note where code names diverge from glossary terms (never invent entities from the glossary without code basis); when `none`, `empty`, or `broken`, state that status verbatim. Name the canonical entities from the type/contract seeds, attach the ripple-group files, auto-detect the architecture style per entity, place each entity's files across its style-appropriate lifecycle stages, **judge ownership per the style-specific rule** (CRUD: `writers=1` -> that module owns; `writers>=2` -> `owner: NONE`; event-driven: multiple owners by design, EMIT owns schema, each HANDLE owns side effects; CQRS: WRITE aggregate owns invariant, READ is a projection — no independent owner; pipeline: TRANSFORM stage owns; hexagonal: DOMAIN owns ports, each ADAPTER owns its impl), and record cross-entity edges. Output L0 (Entity | Style | Outbound edges) + per-entity L1 (name each entity, style, stage placement with style-specific stage names, owner per the style's rule, unguarded/split-brain notes). Cite repo-relative `file:line` from the repository root (never bare basenames — `service.ts:34` is un-greppable); emit the model only, no findings."

## Wave-1 lens prompts (Step 5b)

- **G — God-file / oversized-module** (per `godfile-candidates` row — NOT raw `size-outliers`): `lens-analyst` — "For `{file}` ({loc} LOC, {x}x median, {cats} concern categories, cohesion {coh}, flagged: {reason}), name each DISTINCT responsibility with its line-range and the natural split boundary — name each extractable unit and its target filename. Do NOT say 'split into modules'. Severity = responsibility-mixing FIRST (category count + reason), then x_median scaled by inbound blast; when the Slop Map carries a `Complexity (context)` row for this file, cite it as a supporting anchor. A file flagged for mixed responsibilities is high-severity regardless of LOC — the mixing IS the defect, not the size. A file rescued by cohesion is not a candidate; do not invent one from `size-outliers`."
- **Lc — Low cohesion / disjoint responsibilities** (per `low-cohesion` row): `lens-analyst` — "For `{file}` (cohesion {coh}, {syms} top-level symbols, {islands} disjoint islands), identify the clusters of top-level symbols that never reference each other. Per cluster emit: its responsibility, its symbols + line-range, and the file it should become. Severity = island count + spread across responsibilities. This is NOT a size finding — flag low cohesion even at normal LOC."
- **D — Semantic duplication / parallel implementations** (per `---dup-families---` row, top-ranked first; plus `dup-candidates` pairs jscpd did not cover): `lens-analyst` — "When jscpd ran, its families are AUTHORITATIVE. A family is one block and every copy of it; it is ranked by spread ({areas} areas, {folders} folders) because duplication matters to the architecture when it crosses modules. For family `{F}` read every listed copy and answer the architecture question: which module should OWN this logic, and which copies should import it instead? A copy across areas whose owner already exports it (an app-layer copy of a lib function) is a boundary finding — say which side breaks it. Before emitting, read each copy's header comment: a copy documented as an accepted exception (a named twin, a standing decision, a boundary that forbids importing — e.g. two processes that must not import each other) is NOT a defect; report it as `accepted twin — {file:line of the note}` and do not score it. For a `dup-candidates` pair: `via=lines`/`both` = literal copy-paste — anchor on the contiguous block. `via=structural` = Type-2 clone — read for matching control flow. REJECT convention idioms (CRUD scaffolding, error boilerplate, re-export facades). If the shared block is a repeated DECLARATION that should be a named type/helper, emit tagged **M (missing abstraction)** — don't force it into D."
- **D pair check** (only when `peers=on` was passed and D ran): `peer-comparator` on the strongest D pair. It emits Mirrored / Missing / Diverged / Intentionally-absent, no severity. Without the token, skip it and record `peer comparison: off (default; peers=on runs it)` in the artifact's notes.

Also dispatch in the same message:
- **Agent — integration-scanner:** "Map inbound references, outbound dependencies, and wiring for: {size-outliers + godfile-candidates + dup-candidate files}. Flag hubs (>= 3 consumers) and boundary crossings. Connections only — feeds blast-radius."

## Wave-1 sweeper prompt (Step 5b2)

```
Target: {target}   Layers: {layer table}

Wave 1 findings (G, Lc, D only): {paste every finding with id, lens, file:line, verbatim line, severity, one-liner}
Co-change pairs: {paste ---co-change-candidates--- rows}

Group by shared file / concept / boundary / co-change pair. Per group, re-read the cited code. Emit only compounds with >= 2 file:line facts from DIFFERENT files. Name the root architectural decision behind each. Output: IX-{n} blocks per your format. These feed the steering checkpoint and Wave 2 context.
```

The Wave 1 sweeper output is lightweight — typically 0-3 compounds. Its findings:
- Feed the steering checkpoint (so the developer sees "these god-files interact" before deciding on Wave 2)
- Are passed to Wave 2 lenses as context ("when analyzing concept fragmentation, check these interacting god-files first")
- Are re-consumed by the full sweeper (Step 6.5) alongside Wave 2 findings

## Claim-verifier prompt (Step 6)

```
Verify each candidate finding against actual repository state. You have Read access to the whole tree.

Findings (verbatim — id, file:line, the quoted line, lens, provisional severity):
{paste every candidate slop finding}

For EACH finding:
1. Re-find the verbatim quote in the cited file (prefer `rg` over `grep`). Absent -> Falsified. Present at a different line -> rewrite the citation, continue. Present -> continue. While here, normalize the citation's PATH: if it is a bare basename or target-relative fragment, rewrite it repo-relative from the repository root (an ambiguous path is as broken as a wrong line). For a duplication / missing-abstraction SHAPE claim, you MAY also confirm the shape's structural occurrence count via `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/structural.mjs" --tool ast-grep --pattern '<shape>' --lang <l> <target>` (read-only) rather than trusting a regex count.
2. If the finding claims behavior reachable elsewhere (a consumer, a duplicate definition site, a peer invariant, a dead export's callers), Read those files too — do not trust a single-file view.
3. For a duplication claim, confirm both ends still exist and still diverge as described. For a dead-abstraction claim, confirm there is genuinely no consumer.

System-Model ownership claims (from Step 2.7 — each `owner: NONE` entity, with its write-site rows):
{one line per owner-NONE entity: entity | claimed write sites (file:line each) | "no owning module"}

For EACH ownership claim: re-find the write sites in the code (all of them — a single-writer reality falsifies the claim). Tag with the same vocabulary: Verified (>=2 live writers / genuinely no owner), Weakened (fewer writers than claimed but still >1), Falsified (one owner exists or the write sites are gone).

Return ONE row per finding: `FINDING <id> | <Verified|Weakened|Falsified|Resolved|Unverifiable> | <one-sentence justification citing file:line>`.
- Verified — quote matches, claim reproducible.
- Weakened — true but narrower than stated (severity drops one tier).
- Falsified — quote does not match, or contradicted by code the lens did not read.
- Resolved — the defect was real and its fix is already present in the cited code.
- Unverifiable — after a trace was attempted, reading cannot settle it; name the run that would.
Citation contract applies. No new findings.
```

## Interaction-sweeper prompt (Step 6.5)

```
Target: {target}   Layers: {layer table, one line each}

Verified finding set (each: id | lens | file:line | `verbatim line` | severity | one-line what-it-is):
{paste every Verified/Weakened/Unverifiable finding from Step 6 (mark each Unverifiable one with its settling run), plus the 10dim candidates already in hand if any}

Co-change pairs (hidden coupling, no import edge): {paste ---co-change-candidates--- rows from Step 2}

Group by shared module / concept / boundary / data-flow / co-change pair — NOT by lens. Per group, re-READ the cited code and emit only compounds grounded in >= 2 `file:line` facts from DIFFERENT files. Name the single architectural decision (the root cause) behind each. Promote the aggregate severity when the interaction itself is the defect. No new atomic findings, no remediation.
```
