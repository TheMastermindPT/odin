# Test Contract Authoring — think like a tester

Read this before authoring or changing a slice's Test Contract. Keep the contract
once in its authoritative brief; scheduling views link to its section and hash.
This file owns the authoring format and discipline across design,
plan, and revise. Execution and review use `candidate-workflow.md`.

**Before writing, think like a tester.** A Test Contract that only
asserts the happy path with a single fixture value will produce
survivors at mutation time — the same gaps you'd catch now at design
time, where they cost one sentence instead of a test rewrite plus a
mutation re-run. Describe approved behavior before choosing implementation;
the contract is an obligation, not proof that unbuilt code works.

1. Boundaries. Every conditional and range check has edges. If
   `if (remaining > 0)` has three values that matter (-1, 0, 5)
   but the Oracle only tests 5, you haven't proven the function
   handles the boundary. The Oracle should pin the edge.
2. Invariants. What must always be true? If remainingSets can never
   go negative but the Oracle never asserts non-negative, a sign
   flip at mutation time survives undetected. Assert the invariant.
3. Error paths. A function that validates and throws on bad input
   needs an Oracle that asserts the throw. If you only test valid
   input, every error-path mutant survives. Cover each error surface.
4. Branch coverage. Enumerate meaningful alternatives in the approved behavior.
   During candidate review, inspect reachable implementation paths for missing
   scenarios. Several branches can implement one behavior; branch counts alone
   do not prove coverage. Add independently justified scenarios for real gaps,
   not TDD-exempt labels for untested behavior.
5. Situations. When a slice maps several inputs or states to one outcome
   (a precedence, a classification, a verdict), its Test Contract includes a
   concrete situation -> output table and the precedence order, so every state
   the inputs can take has one stated output.
6. Order of events. Only when two or more things that run on their own (the user,
   a worker, a timer, a request) change the same state: ask of each answer "what
   if this comes late, twice, or after the next action?". Write each rule that
   must hold in every order as a Behavior of its own, with "always", "never" or
   "before" in it and one short sequence as its example: "An urgent job always
   goes before the next routine one. Example: a routine job runs, add urgent A
   and B, A is done -> B comes next, then the routine one." Say also when a message or a flag
   goes away. Take the rule from what the user should see, not from the code. A
   slice of texts, layout or plain conversion has no such rules: write none.

## Order rules

A test of one sequence does not prove an order rule. The implementer, per rule:

- writes the example as an ordinary test, titled with the behavior ID;
- where the parts take their worker, clock or store from outside, adds one test that
  plays many random sequences of the same events against a fake and checks the rule
  after every step. It uses a fixed seed, so a proof can repeat it, and the project's
  property testing library (such as fast-check or Hypothesis). When the project has
  none, a small seeded loop does; a new dependency is the developer's choice;
- keeps each sequence that failed, cut to its shortest, as a test of its own;
- decides for each failure whether the code, the fake or the contract is at fault. When
  the contract does not say, ask the developer: never bend the rule to the code.

Leave the random test out where the fake would be as large as the code it tests, and
say so in the TDD evidence. The written rule and its example stay.

## Format

Use `### Test Contract:` for executable phases, or one level deeper for design
slices. The contract holds intent only: each Behavior has a stable ID, a
plain-language expectation, and one exact example (input -> expected outcome),
which is what the human approves. For example:

```markdown
### Test Contract:
- **Behavior B1**: At the agreed limit, another item is rejected without changing the collection.
  - Example: capacity 2, existing [A, B], add C -> capacity failure; collection remains [A, B].
```

Write each behavior in that form: a `-` at the start of the line, the name in bold, a
colon, and the text on the same line. The short form `- **B1**: ...` is read too, when
the ID has a digit. An ID stands once in a contract; the same ID in another slice's
contract is fine.
`odin approve check`, `odin approve record` and `validate-artifact.mjs --finalizing`
refuse a contract, since a test would be missing, in three cases only:
- an ID stands in two behaviors that are read;
- an item at the margin has the bold name Behavior (or Behaviour) and an ID, with a colon
  or with an example under it, and is not read (such as `Behaviour`, or `*` or `1.` for a
  bullet);
- no behavior is read in the whole contract, and no TDD-exempt item.

`odin preflight` lists these in `data.unchecked`. In a contract approved before, and in a
fix round's (`fix<N>`), they are only warnings, and the question that asks the developer
to accept the work names them. Everything else that may be a behavior, such as
`- **B4** moves to the next slice` or an `Example:` under an item that is not read, is a
warning and is never refused. If it is a note, take the bold ID away. Known: a draft that
was saved inside the approved copy of another slice only warns too, since a copy does not
say which slices were approved, so settle the warnings of a contract before you ask.

Implementation detail stays out of the approved text: seams, test paths, Expected
red reasons, bindings, mutation scopes, commands, run order and cross-references.
Each behavior's test starts its title with the behavior ID (`B1: rejects an item
at capacity`), so the slice preflight finds it in the test files the slice
changed. A Python test is a function titled `test_<id>_<what>`
(`test_b1_rejects_empty_item`), which the preflight finds by its `def`; its
Expected red is a pytest outcome: an `AssertionError`, or an
`ImportError`/`AttributeError` that names the new symbol the slice adds, never xfail.
A Vitest or Playwright test's Expected red may be a missing module the slice adds:
the spec cannot load only because it imports a file the slice adds
(`Cannot find module '../src/cart'`, with `src/cart.ts` new in the slice), which
`odin reprove-red` reads as `failed-import`. A missing package, a syntax error, an
unresolved alias (`@/cart`) or a module that exists at the base never qualifies; a
missing named export from an existing file is an ordinary failing test.
A raises behavior may also red as `Failed: DID NOT RAISE <X>`, only when `<X>`
is the exception the test expects (`with pytest.raises(FixtureError)` first
fails as `Failed: DID NOT RAISE FixtureError`). A behavior that maps one
exception to another may red with the input exception escaping unmapped, only
when the expected red reason named that type before the first run and it
differs from the target exception ("a missing file becomes `FixtureError`"
first fails with the named `FileNotFoundError` escaping). An escaping exception
the reason did not name, a `DID NOT RAISE` for another exception, or a generic
setup crash (a `TypeError` from a typo, a `NameError`) never qualifies.
The implementer writes the expected red reason into the TDD evidence
before the first run.

What reopens approval: adding, removing or changing a behavior or its example.
Work done to reach an approved outcome (tuning values, extra tests, fixtures) is
evidence, never a new behavior.

When a slice intentionally retires a test owned by an earlier approved slice (for
example, by removing a state that test depended on), name the retirement inside the
contract text approved by the developer as
`- Retires <slice-id>: <file> :: <test> -- <reason>` (omit `:: <test>` for a
whole-file test). Because `odin preflight` reads retirements only from the approved
contract copy, a retirement in `## Developer Context` (including a `fix<N>`
contract) or `## TDD Evidence (implement)` never qualifies: add it to the slice's
approved contract through `/odin:revise` and accept the slice again.

The `Test:` and `Expected red:` lines below stay valid and optional. Use them
for a pin (a test that must already pass, whose file the slice does not change)
and keep them in existing contracts.

When a behavior has no `Test:` line and `odin preflight` finds tests by behavior
ID in changed files, it checks each match against the base: tests unchanged since
the base are named in diagnostics and left out, and undecidable ones (such as a
file unreadable on one side, a repeated title, a table held in a variable, or a
test built by a loop or callback) stay as `unchecked` (never a clean preflight).
Likewise, `odin reprove-red` returns `uncertain` (never proven) for a red resting
on tests unchanged since the base (`data.unchanged_red`). When an unchanged test
genuinely proves the slice (for example because a changed helper or fixture drives
it), name its title on a `Test:` line (one of the first three titled forms below,
such as `` `title` in `file` ``); a whole-file `Test:` line does not clear it.
A test that another slice was accepted with, and that is unchanged since, is that
slice's and never stands for this behavior (`data.other_slices`).

`odin reprove-red --support` takes a test helper inside a `src` folder only when the
slice's own approved contract names it, on a `Test support:` line under the behavior
whose test needs it: ``  - Test support: `src/cart-fake.ts` `` (the path from the
repository's top; more paths after `, `). Odin does not check who uses the file. When the
application uses it, the proof runs the slice's own code at the base and proves nothing,
so name only a file you know is for tests alone. Show the developer the files the refusal
lists as mentioning its name, and have the changed contract approved again. A line in
another slice's or a fix round's contract does not count.

### Test line grammar

A `Test:` line (or each item under a `Tests:` line) is one or more clauses
separated by `; `. Each clause takes exactly one of four forms; a code span is
text in backticks:

| Form | Example | What the slice preflight checks at the candidate |
| --- | --- | --- |
| `` `T` -> `P` `` (more titles joined by `and`) | `` `rejects an item` -> `src/a.test.ts` `` | each title is in the file |
| `` `T` in `P` `` then any prose | `` `rejects an item` in `src/a.test.ts`, one row per code `` | the title is in the file |
| `` rewrite in `P` (`T`) `` | `` rewrite in `src/a.test.ts` (`rejects an item`) `` | the title is in the file |
| `` `P` `` (more paths after `,` or `and`) then any prose | `` `src/a.test.ts` (new), one row per class `` | whole file: it exists, and the slice changed it unless the behavior is a pin |

`P` is a file path with an extension, written from the repository root or from
the plugin folder the brief belongs to; a bare file name works when only one
file has that name. Prose after the leading code spans is not checked, so name a
title (the first three forms) whenever one exists; the whole-file form proves
only that the slice wrote the file. Any other wording is unreadable: the preflight
lists it as `unchecked`, and `validate-artifact.mjs --finalizing` rejects it in
the sections being approved: every section no approved copy already holds word for
word, or of these only the ones its `--slice <id>` options name. Other sections only
warn, so approved text is never edited to pass.
In a `.py` file a title is a test function's name, with its classes before it
(`TestCart::test_b1_x`) and an optional `[case]` id; the preflight checks its
`def` and `class` lines, never a string. Name the class when several classes of
the file have a test of that name; a bare name that is also a function outside a
class means that function.
`test-contract.mjs` is the one reader of this grammar.

Use the strongest checkable oracle. Justify any genuinely nondeterministic
expected value; do not weaken exact behavior to shape/presence assertions.
Check the current source so Expected red is plausible. If behavior already
exists, record that fact and refine the missing behavior instead of inventing red.
A test that must already pass before its slice (a pin guarding kept behavior)
states `Expected red: none — pin`; validate does not re-prove it. For a pin-first refactor (characterization tests guarding existing behavior before restructuring code), state `Expected red: none — refactor pin`: unlike a plain pin, its test may be new or changed in the slice, and validate proves it green at base (`odin reprove-red --expect green`) and green at the candidate on the identical test.
Name an `it.each` test, or one titled in a loop, by its title as written,
placeholders included (`adds (%s)`, `a ${kind} is refused`), so validate can match its cases. A slice that adds a row to a table that passes
names the whole test, not the row: its proof counts the new row's red. A revision's Expected red names
the revision it was observed at (`at <sha>`), so validate re-proves it there
when that revision is not the slice's parent.
List automated commands and observable manual criteria separately under
`### Success Criteria:`. A success-criteria reference is not evidence of a pass.

A genuinely non-behavioral item uses `- **TDD-exempt**: item - reason`.
Configuration changes and refactors may affect behavior; labels alone do not
qualify them. Repository-required TDD cannot be waived by an artifact marker.
