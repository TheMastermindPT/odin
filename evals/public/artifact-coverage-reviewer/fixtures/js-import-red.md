---
date: 2026-11-26
author: lead-engineer
commit: 0fbbdf5
branch: feat/w3a
repository: odin
topic: "JS/TS red (import) and JS support-code non-overlay"
tags: [design, reprove-red, javascript]
status: in-review
lane: normal
lane_reasons: ["changes a red-proof gate"]
last_updated: 2026-11-26
last_updated_by: lead-engineer
---

# JS/TS `red (import)` and JS support-code non-overlay

## Intent

`odin reprove-red` accepts a Python test that fails because it imports what the
slice adds. A Vitest or Playwright spec in the same position reads
`failed-to-load` today, which means changes-required. This slice gives JS/TS the
same honest import red, and then stops JS runs from overlaying support code under
the test tree (Python already does both).

Measured with real Vitest before writing this contract:

- An import of a file that does not exist yet fails at the file level:
  `Cannot find module '../src/new' imported from <abs test path>`. No assertion
  results come back.
- An import of a package that is not installed fails with `Cannot find package
  'left-pad-nope' imported from …`, which can be told apart.
- A missing named export from an existing file is not a load error: Vite rewrites
  the import into a property access and the test fails with `TypeError: (0 ,
  __vite_ssr_import_0__.missing) is not a function`, already an honest `failed`.

Non-goals: tsconfig `paths` or vite `resolve.alias` resolution; Vitest
`setupFiles` detection (deferred); whole-file `odin reprove-red` runs with no
`--test` flag (this slice covers named-test load-error bucketing only).

## Decisions

- D1. Aliases (`@/x`) stay `failed-to-load` (changes-required), never `uncertain`
  (which means unavailable tests with runnable rerun tails). Diagnostic:
  `unresolved specifier '@/x' (alias or missing package; only relative or
  scratch-local paths prove import red)`. When the message already holds a
  scratch-local absolute path, the scratch-path rule decides.
- D2. `__mocks__/` is test wiring (like `conftest.py`) and is overlaid. JS/TS files
  in `mocks/`, `fixtures/`, `e2e/` and `testing/` are support code, not overlaid.
- D3. JS load errors are judged per load record, not per run: Vitest keeps
  running the other spec files when one fails to load.

## Next Slice

`slice_id: s1`. Behaviors B1-B4.

Affected source/test paths (the seams this slice reads and changes):
`skills/_shared/reprove-red.mjs`, `skills/_shared/import-red.mjs`,
`skills/_shared/source-vocab.mjs`, `tests/reprove-red.test.mjs`, the fixture zoo
tests.

## Test Contracts

### Test Contract: s1

- **Behavior B1**: A Vitest or Playwright spec whose load error is a missing
  module, resolved to a file the slice adds (it exists at the slice commit and not
  at the base), buckets as `failed-import`. A run where every named test is
  `failed-import` or `failed` has outcome `red (import)`, which `odin reprove-red`
  maps to acceptable. Load errors are judged per file: in a mixed run, a valid
  import red reads `failed-import` while a syntax error in another file stays
  `failed-to-load`. Only a broken or stopped run (or Python's collection abort)
  turns `not-found` into `unavailable`; a `not-found` test in a JS file that loaded
  stays `not-found`. The `redElsewhere` diagnostic covers `red (import)` too.
  - Example: `tests/cart.test.ts` imports `../src/cart` and the slice adds
    `src/cart.ts` -> `failed-import`, `red (import)`, acceptable.
- **Behavior B2**: Every other load failure stays `failed-to-load`
  (changes-required), each with a diagnostic naming why it is not an import red:
  a missing package (`Cannot find package …`, or Vite's `Failed to resolve import
  "zod"` for a non-relative, non-scratch specifier), a module that exists at the
  base, a module the slice does not add, a syntax or transform error, a runtime
  error thrown while the module loads, an alias (D1), and an absolute path outside
  the scratch copy or a `../` that escapes the repository.
  - Example: same spec, but `src/cart.ts` exists at the base -> `failed-to-load`
    with `module exists at the base`, changes-required.
- **Behavior B3**: JS overlay parity in non-Python runs, under the test-tree
  folders the vocabulary names (`fixtures/`, `e2e/`, `testing/`, `mocks/`,
  `__mocks__/`): test files, `__mocks__/` files and non-JS data are overlaid; JS/TS
  code files (`ts`, `tsx`, `mts`, `cts`, `js`, `jsx`, `mjs`, `cjs`) are support
  code and are not: a changed one keeps its base version, an added one stays
  absent, a deleted one stays, each with `diagnostic: not overlaid: <file> (not a
  test file: support code runs at its base version)`. A non-JS code file under
  `fixtures/` (a `.py` file in a JS repo) is data and is overlaid.
  - Example: the slice changes `tests/fixtures/store.ts`, which exists at the base
    -> not overlaid; the base version runs, with the `not overlaid` diagnostic.
- **Behavior B4**: The JS support-code rule (`isJsSupportCode`, beside
  `isPythonSupportCode`) lives in `skills/_shared/source-vocab.mjs`, the one owner
  of both languages' rule, with the language explicit.
  - Example: `isJsSupportCode("tests/fixtures/store.ts")` -> true;
    `isJsSupportCode("src/__mocks__/api.ts")` -> false;
    `isJsSupportCode("tests/fixtures/cart.json")` -> false.

### Situation -> output

| # | Situation | Bucket | Outcome / verdict |
|---|---|---|---|
| 1 | `tests/cart.test.ts` imports `../src/cart`; the slice adds `src/cart.ts` | failed-import | red (import) / acceptable |
| 2 | Same, but `src/cart.ts` exists at the base | failed-to-load + "module exists at the base" | changes-required |
| 3 | Imports the `zod` package, not installed | failed-to-load + "missing package" | changes-required |
| 4 | Imports `{ newFn }` from the existing `src/a.ts`; the slice adds `newFn` | failed (TypeError) | red / acceptable (already today; pinned) |
| 5 | The spec has a syntax error | failed-to-load + "not an import error" | changes-required |
| 6 | Imports `@/cart` (an alias); the slice adds `src/cart.ts` | failed-to-load + D1 diagnostic | changes-required |
| 7 | The slice adds `tests/fixtures/store.ts` and the test imports it | not overlaid; failed-import (resolves to an added file) | red (import) / acceptable |
| 8 | The slice changes `tests/fixtures/store.ts`, which exists at the base | not overlaid, the base version runs | whatever the base version gives (pinned) |
| 9 | The slice adds `tests/fixtures/cart.json` | overlaid (data) | |
| 10 | The slice changes `src/__mocks__/api.ts` | overlaid (wiring) | |
| 11 | Playwright `e2e/pages/cart.page.ts` (a page object) is added | not overlaid; failed-import through the Playwright load-error path | red (import) |
| 12 | Directory import `../src/cart`; the slice adds `src/cart/index.ts` | failed-import | red (import) |
| 13 | Two specs: one failed-import, the other passed | existing precedence: any passed means changes-required; `redElsewhere` diagnostic | changes-required |
| 14 | `--in web`: `web/tests/cart.test.ts` imports `../src/cart`; the slice adds `web/src/cart.ts` | failed-import (the report's run-dir coordinates are mapped to the repository) | red (import) / acceptable |
| 15 | An overlaid `src/__mocks__/api.ts` imports `../../src/new.ts`, which the slice adds | failed-import (resolved against the `imported from` file) | red (import) / acceptable |
| 16 | File A is a valid import red, file B has a syntax error | A failed-import, B failed-to-load naming B | changes-required |
| 17 | `--test tests/b.test.ts::bad_name` in a file Vitest loaded | not-found | changes-required |
| 18 | Native ESM: `The requested module '../src/a.js' does not provide an export named 'newFn'`, the slice adds `newFn` to `src/a.ts` | failed-import | red (import) / acceptable |
| 19 | `imported from` is an absolute path outside the scratch copy | failed-to-load + "outside scratch" | changes-required |
| 20 | The slice adds `tests/fixtures/helper.py` in a JS repo | overlaid (data) | |

### Resolution rule

- Strip `?query` and `#hash`, then resolve the specifier relative to the
  importing file (the message's `imported from`, else the report's file entry,
  mapped to repository paths through the scratch copy and the run folder).
- Try `''`, `.ts`, `.tsx`, `.mts`, `.cts`, `.js`, `.jsx`, `.mjs`, `.cjs`, then
  `/index.<same list>`. A JS extension swaps only to its TS counterparts (`.js` ->
  `.ts`/`.tsx`/`.jsx`, `.mjs` -> `.mts`, `.cjs` -> `.cts`, `.jsx` -> `.tsx`); never
  `.json` or `.css`.
- Red only if a candidate is a file the slice adds and no candidate exists at the
  base.

### Precedence (per load error, first match wins)

1. `Cannot find package`, or a non-relative, non-scratch specifier in Vite's
   `Failed to resolve import` -> not red (missing dependency).
2. `Cannot find module '<spec>'` (or Vite's `Failed to resolve import` / `Failed
   to load url`) with a relative or scratch-local absolute `<spec>` -> the
   resolution rule: red if it resolves to an added file, else not red with the
   reason.
3. A native ESM `does not provide an export named '<name>'` -> red only when the
   slice adds `<name>` to the resolved file.
4. An alias -> D1.
5. Anything else (SyntaxError, transform error, a thrown error) -> not red.

Several load errors in one file: the first decides; the rest are listed in the
diagnostics. CRLF in messages and Windows absolute paths (`C:/…`) in `imported
from` are read like LF and POSIX paths. A Playwright run that stops on a
non-target file stays broken, as before.

## Verification Notes

- The Playwright wording is measured with a real Playwright in a fixture-zoo case
  and pinned verbatim, never assumed.
- Python's import red and its support-code non-overlay are unchanged.

## Developer Context

- The non-overlay half is safe only together with B1: an added helper now reads
  `red (import)`, not `failed-to-load`.
