<!-- Read by architectural-review SKILL.md at Step 5a, when assembling the Slop Map shared by both lens waves. Content moved verbatim from SKILL.md — the exact map template. Fill every row from the Step 2 outputs; apply as written, do not reword. -->

# Slop Map — template

```
Target: {target}   Layers: {layer table, one line each}
Metrics: median {loc_median} LOC, p90 {loc_p90}
Size outliers: {path  loc  x_median rows — raw LOC context}
God-file candidates (G gate): {path  loc  x_median  cats  coh  reason rows from ---godfile-candidates---}
Low-cohesion (Lc): {path  coh  syms  islands rows from ---low-cohesion--- — disjoint responsibilities, any size}
Complexity (context): {path  decisions  per100  loc rows from ---complexity--- — severity anchor for G/Lc, NOT a gate}
Export-usage flags: {path  exports  inbound rows where inbound is 0 or low; PLUS dead-exports-semantic rows when semantic.mjs ran (on `ran-partial` an empty block proves nothing — keep the inbound=0 rows)}
Test-density flags: {path  cases  asserts  ratio rows}
Dup-candidates: {jscpd ran: the dup-families.mjs ---dup-families--- rows (copy families ranked by spread, with ---dup-areas---) = AUTHORITATIVE, plus its header counts (test_test, test_prod, same_file, import_only); ---dup-candidates--- = corroboration + structural-Type-2 supplement}
Co-change pairs (Tc): {fileA | fileB  support  conf rows — hidden coupling, no import edge}
Feature-envy (Fe): {feature-envy-semantic rows when semantic ran clean (warrant `semantic: ran`); on `ran-partial`, or when the semantic block is empty, ALSO the ---feature-envy-candidates--- rows; else ---feature-envy-candidates---}
Write-sites (S ownership): {write-sites-semantic rows when semantic ran clean and the block is non-empty; on `ran-partial` the union of write-sites-semantic and ---write-sites--- rows; else ---write-sites--- — writers>=2 = scattered write path}
Type fragmentation (C): {type-fragmentation-semantic rows when present — kind=drift / kind=same-shape; structural seed for the C lens. On `ran-partial` an empty block means C is UNMEASURED, not clean}
Catch-swallows (Fp): {path  swallows=N rows — deterministic failure-propagation seeds; the Fp lens rejects justified suppressions, then confirms}
Bus-factor: {path  commits  authors  top_share rows — knowledge-concentration weight for triage/Risk Rollup, NOT findings}
Tool ground-truth: depcruise {violations summary; per-folder instability Ca/Ce/I; circular; orphans}; stability {DC-sdp- SDP violations; cycles (sole cycle signal on the madge fallback path); volatile-hubs — prioritization weight, NOT findings}; layer-model {LM- breaches from the Step-3 generated config, when validated}; knip {dead-code summary}; coverage {per-file stmt/branch/fn% + branch-gaps}; mutation {per-file killed/survived/score% from ---mutation--- when present; scope line values: "full" = missing target files are clean (StrykerJS filtered no-executable-code files), "partial" = missing files were never mutated (unknown, NOT clean), "detected" = whole-repo target — the report IS the target, read like "full", "none"/"empty"/"parse-error" = no usable report — T lens runs on coverage + test-density alone}
Arch-lint (ast-grep): {AS- findings — file:line — rule-id — severity} | omitted when pack absent
Arch-lint (opengrep): {OG- taint findings — source→sink — rule-id — severity} | omitted when pack absent
CodeScene (CS-): {file — score — smell} | omitted when MCP unavailable
Standing decisions: {key — scope — rule, one per accepted `.odin/decisions/` entry from Step 2.4 — do NOT raise what a rule rules out for its scope} | omitted when none accepted
Domain glossary: {built ({kept_lines} lines[, truncated: {truncated}]) | empty | none | broken ({summary}) — from Step 2.5 `odin glossary`; glossary text is passed to entity-mapper and the C lens only}
```

## Context isolation and citation contract (Step 5a)

**Context isolation (load-bearing):** each lens agent receives EXACTLY the Slop Map + its specific file list. Do NOT paste raw agent dumps or another lens's output into a lens prompt. Citation contract: every `file:line` MUST carry the verbatim line in backticks; omit any finding you cannot quote. Paths are **repo-relative from the repository root** (`lib/generation/adaptive-context/validation.ts:311`), never bare basenames (`validation.ts:311`) or target-relative fragments — real codebases have many files named `service.ts`/`types.ts`, so a shorthand cite cannot be grepped to one location and the verify gate treats it as broken. Quotes are **character-exact**: never paraphrase, never normalize punctuation (a dropped apostrophe makes the quote un-greppable); when a line is too long, truncate with a trailing `...` so downstream matchers know it is a prefix. Include these rules verbatim in every lens dispatch.
