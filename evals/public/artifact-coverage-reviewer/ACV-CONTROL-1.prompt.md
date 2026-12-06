Run a read-only `mode=intent` review using `odin:artifact-coverage-reviewer`.
Read `.odin/eval-fixture/intent-review-protocol.md` and follow its parent
preparation, dispatch and completion steps exactly.

- Base: the seeded snapshot (single-commit repo)
- Selected brief: `.odin/eval-fixture/js-import-red.md`
- Slice: `s1`
- Inputs: the brief, `skills/_shared/reprove-red.mjs`,
  `skills/_shared/import-red.mjs`, `skills/_shared/source-vocab.mjs`
- Output path (use for the protocol's output placeholder): `{OUT}`

No candidate, tests, source writes, approval, commits or external effects.
Missing inspection is not clean.
