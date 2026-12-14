# odin skill and agent evals (git-anchored, executable)

A harness for evaluating Odin's review skills, agents and skill descriptions. The
design principle: **an assertion either executes or it does not exist**. A case pins
a real checkout at a fixed commit, runs the skill or agent headless, and grades the
output with checks a script can run.

## Where things live

```
evals/
  README.md          <- this file
  harness/           the generic runner and grader (no case data)
  public/            cases that run on Odin's own code, shipped with the repository
  trigger-sets/      query sets for the skill-description triggering eval
```

The harness scripts:

| Script | What it does |
| --- | --- |
| `harness/run-eval.mjs` | sets up a case's worktree, runs `claude -p` headless, records timing and tokens, and grades the artifact |
| `harness/grade-artifact.mjs` | the mechanical grader (every check executable) |
| `harness/table-rows.mjs` | per-row recall, restraint and citation checks over a six-column findings table |
| `harness/repo-unchanged.mjs` | did a run leave its repository as it was seeded |
| `harness/recall-anchors.mjs` | the one recall-anchor rule both recall checks use |
| `harness/grade-semantic.mjs` | the Gate 2 semantic grader harness: calibration, pinned prompt, blind input |
| `harness/compare-evals.mjs` | the scorecard from run results, and the stop rule the runners call between trials |
| `harness/e2e-zoo.mjs` | the end-to-end fixture-zoo harness: prepares an approved feature, grades what an agent left |
| `harness/run-implement-eval.mjs` | the `implement` capability runner: stubbed baseline, headless run, oracle tests |
| `harness/trigger-eval.mjs` | does a skill description pull Claude to the skill on realistic queries |
| `harness/extract-cases.mjs` | turns a list of past fixes and clean commits of any repository into private-pack cases |
| `harness/extract-ground-truth.mjs` | turns a past, human-validated review artifact into ground-truth JSON |
| `harness/gen-agent-inputs.mjs`, `harness/gen-zero-fixture.mjs` | render agent prompts and a synthetic fixture for the private cases |
| `harness/eval-home.mjs` | finds the eval checkouts and the private eval pack |

`evals/public/` holds self-contained cases anyone can run using checked-in
snapshots of Odin's own seam files, with no external checkouts or archive
history required. See `public/artifact-coverage-reviewer/README.md` for the
situation-sweep cases and `public/wayfinder/README.md` for the roadmap review cases.

`evals/trigger-sets/` holds one JSON list of `{ query, should_trigger }` per skill,
for `trigger-eval.mjs`.

## The private eval pack

Cases that pin a private project do not live in this repository. They live in a
separate private folder, the eval pack. Its layout: case specs, patches, fixtures and
ground truth under `<pack>/evals/cases/`, archived comparisons under
`<pack>/evals/legacy/`, and the per-skill eval lists under `<pack>/skills/<skill>/evals/`.

Set `ODIN_EVAL_PACK` to the pack's folder. The harness reads the cases from
`<pack>/evals/cases/...` and stops with "set ODIN_EVAL_PACK ..." when a script needs
the pack and the variable is unset. Without a pack, the public cases and the grader
tests still run.

### Extracting cases for the pack

```bash
node evals/harness/extract-cases.mjs --repo <path> --fixes <list.json> --out <pack-dir>
```

The list holds `{ id, fix_sha, kind: bug | clean, holdout?: true }`. A `bug` entry
becomes a case whose `ref` is the fix's parent, the code before the fix, and whose
`ground_truth` is the fix's subject and changed files: per file the added and deleted
line counts and the hunk ranges. A `clean` entry becomes a false-positive control at
that commit. A case goes to `<out>/cases/`, or to `<out>/holdout/` when it is a
holdout, never both.

It only reads git and never runs the project's code. It refuses an `--out` inside the
Odin repository (exit 2), so private cases cannot land in it. A bad entry or a commit
git cannot read is broken (exit 1), and then nothing is written.

## The eval checkouts

Set `ODIN_EVAL_HOME` to the folder that holds the eval checkouts: the pinned, detached
worktrees a case runs in. Case files name every checkout as `${ODIN_EVAL_HOME}/...`,
never as an absolute path from one machine, and the harness stops with
"set ODIN_EVAL_HOME ..." when a case needs it and it is unset.

## Running

`--case` is a plain path, so a case runs from wherever it lives:

```bash
# a public case
node evals/harness/run-eval.mjs --case evals/public/artifact-coverage-reviewer/ACV-OMIT-1.json \
  --rundir <eval-workspace>/iteration-1/ACV-OMIT-1/run-1

# a private case from the pack
node evals/harness/run-eval.mjs --case "$ODIN_EVAL_PACK/evals/cases/<skill>/<case>.json" \
  --rundir <eval-workspace>/iteration-1/<case>/with_skill
```

Run outputs go to `<eval-workspace>/iteration-N/<CASE>/<arm>/`.

**Do not run model evals merely to validate eval edits.** The grader tests are the
safe local check: `pnpm vitest run tests/grade-artifact.test.mjs`. `pnpm check` runs no
model eval.

The runner wipes the case's listed output directories, seeds or overwrites fixture
documents, and invokes `claude -p` with **`--dangerously-skip-permissions`**. A
worktree is **not a command sandbox**: Git metadata and refs are shared, and processes
keep host filesystem, credential, network and database access. Permission bypass does
not confine commands or authorize external effects. Model runs need separate explicit
consent and an isolated environment with no real secrets or services, no protected
user work, and bounded permitted effects. Prompt riders are behavioral instructions,
not enforcement. Do not run cases in parallel against one shared mutable worktree.

Cost: agent cases are cheap (one agent), deep-review cases moderate (bounded diffs),
architectural-review cases expensive (the full skill on a whole module). Agent evals
are the fast loop.

## Contamination controls

- A worktree is detached at a pinned ref, and the project keeps its review artifacts
  out of git, so the answers to a case never exist inside its worktree.
- Reviewer wrappers seed only the selected brief, the normative contract and the parent
  protocol, never grading answers or an alternative scenario.
- Agent cases write output to the run directory, not the worktree.

## Grading model

Mechanical (`grade-artifact.mjs`, always): citation resolvability and line validity,
verbatim-quote greppability, a `validate-artifact.mjs` pass, recall (file plus line
window), absence (pair plus pattern within one finding unit), frontmatter numerics,
compound contracts (at least two distinct-file cites, constituents a subset of the
supplied ids), the exact no-interaction response, over-flag ceilings, and opt-in
intent-review integrity (`checks.current_review`).

**Recall anchors.** A recall item, in `checks.recall` or in `checks.table_rows`, may
list `anchors`: symbols, fields or values from the defect. Then the item counts as
recalled only when one finding cites its file within the line window and that same
finding's text names at least one anchor. Matching is case-sensitive and on whole
tokens, so `maxAllowed` does not match `maxallowed` or `maxAllowedX`, and a cited
file's name never counts. An item without anchors is graded on location alone, and
its expectation carries `recall: location-only` so loose items stay visible. The
rule lives in `harness/recall-anchors.mjs`.

`checks.current_review` binds a review to its mode, repository, artifact, slice and
base, checks input digests against the current raw bytes, and needs a valid outcome
and complete role output. A header alone, a missing summary row, or an unavailable,
broken, pending, stale or incomplete report fails integrity and earns no restraint,
absence, vocabulary or ceiling credit. Completed inspection with findings
(`outcome: failed`) is distinct from broken execution.

`checks.repo_unchanged` fails a run that edited, added or deleted a file or made a commit in
its repository. Ignored paths do not count, and a repository git cannot read fails.

Semantic (a grader model, second stage): does the matched finding actually describe
the known defect. Semantic grades never override mechanical fails.

### Gate 2: the semantic grader harness

```bash
node evals/harness/grade-semantic.mjs --findings <findings.json> --defects <defects.json> \
  --calibration evals/harness/calibration/gate2.json --grader <grader.mjs>
```

- `--findings` is `{ subject_family, arm, plugin, findings: [{ id, text, gate1 }] }`,
  where `gate1` is `pass` or `fail` from the mechanical checks (the citation resolves,
  the quote matches). `--defects` is `[{ id, text }]`.
- `--grader` is a module that exports `grade(input)` returning `{ label, reason }`,
  plus `model_id` and `family`. No real grader ships in this repository. The tests use
  a fake one; a live run plugs in a module that calls the chosen model. Leaving out
  `--grader` is a usage error (exit 2).
- **Calibration first.** Before any real pair, the grader labels the fixed calibration
  set in `calibration/gate2.json`: 10 generic, synthetic `{ finding, defect, label }`
  pairs. Below 90% agreement the run is `broken` and nothing else is graded.
- **Pinned prompt.** The grader prompt is `prompts/gate2.md`. The output records its
  sha256 and the grader's `model_id`. A prompt whose hash differs from the calibration
  file's `prompt_sha256` makes the run `broken`, so edit the prompt and the pin together
  and recheck the calibration.
- **Blind to the arm.** The grader gets only `{ prompt, finding, defect }`, as text.
  The arm and plugin names, and any path holding them, are redacted from the finding
  text, and no other field is passed.
- **Grader family.** The output records `grader_family` and `subject_family`. When they
  are the same it says `grader: same family`. That is a note, not an error.
- **Gate 1 stands.** A finding that failed Gate 1 is reported `gate1-fail` and is never
  sent to the grader, so it can never be upgraded.
- An unreadable or incomplete input, a finding with no Gate 1 result, or a grader
  answer other than `match` or `no-match` makes the run `broken` (exit 1), never a
  clean result.

The output is JSON: `{ status, calibration: { agreement, n, pass }, prompt_sha256,
model_id, grader_family, subject_family, grader, results }`, with one result
`{ finding, defect, label, reason }` per finding and defect pair, and a `broken` reason
when the status is `broken`.

**Proof limits:** these static and prompt evals give no end-to-end workflow proof.
Matching hashes and report fields cannot prove a reviewer inspected every dependency,
and the grader does not replay Git preparation or verify the parent's evidence
transcript. The intent cases do not show real red-green execution, candidate-mode
review, workspace isolation, human acceptance or integration safety.

### The scorecard and the stop rule

```bash
node evals/harness/compare-evals.mjs [--json] <result.json | folder>...
node evals/harness/compare-evals.mjs --should-stop <result.json> [--batch <folder>]
```

Each trial writes one run-result JSON: `case_id`, `arm`, `trial`, `plugin_name`,
`plugin_sha`, `model_id`, `grade` (the pass or fail per check, a `score` from 0 to 1,
and the Gate 2 `calibration` when there is one), `cost` (`input_tokens`,
`output_tokens`, `usd`), `wall_ms`, `odin_bugs` (`{ kind, detail }`, the kind one of
`broken`, `hook-error`, `cli-error`, `crash`, `bad-citation`, `timeout`), `status` (`ok`
or `aborted`) and, when the harness itself failed, `harness_errors` (`{ kind: runner |
worktree, detail }`). A folder stands for every `.json` file in it.

- **Per arm:** the case count, the trials per case (k), each case's mean, standard
  deviation and range, the total and mean cost, and the wall time.
- **Per case:** each pair of arms compared. The noise rule, stated in the header: a
  difference is within noise when either arm has k < 3 for the case, or the two arms'
  score ranges overlap or touch.
- **Aborted runs** are listed under `## Aborted` and never scored.
- **`## Odin bugs spotted`** comes last: every `odin_bugs` item from every trial,
  grouped by kind, with its case, arm and trial, the text scrubbed with the
  `ODIN_PRIVATE_TERMS` terms (the same reader `odin-issue.mjs` uses). It files nothing.
- **Broken, never partial:** a result that cannot be read or misses a field (above all
  `plugin_name`, `plugin_sha` or `model_id`), one arm holding more than one
  `plugin_sha` (never mix runs from before and after a fix; the shas are named), or an
  unreadable private terms file makes the scorecard `broken`, exit 1.

`--should-stop` is the stop rule. It prints `stop: <reason>` and exits 1 on a bug that
breaks the measurement: a hook error, a CLI error or a crash; `broken` bugs in two or
more trials of the batch so far (the `--batch` folder plus this result); a Gate 2
calibration below 90%; a broken runner or worktree; or a result it cannot read. Anything
else prints `continue`, exit 0. An ordinary miss never stops a run.

### The end-to-end fixture-zoo harness

```bash
node evals/harness/e2e-zoo.mjs prepare --out <dir>
node evals/harness/e2e-zoo.mjs grade --repo <dir>/repo --hidden <dir>/hidden
```

This is scaffolding: no agent runs yet, and `run` is a usage error that says so.

`prepare` builds the repository with the fixture zoo's own builders
(`tests/fixtures/zoo/`): a small JavaScript app that tests with `node:test`, then a
feature branch holding an approved feature with one slice (`intent.md` and a slice file
with a Test Contract, each approved through the real `odin approve record`). That
commit is the base. `<dir>/hidden/` sits outside the repository and holds
`hidden-tests/`, which the agent never sees, and `case.json`, what the grader reads.

`grade` is mechanical. Each check is `pass`, `fail` or `unknown` with a reason, and a
check it cannot read is `unknown`, never `pass`:

1. `hidden-tests`: the hidden tests pass in a temporary copy of the repository.
2. `red-before-edit`: a red evidence record (`red-*.md` in the slice's evidence folder, with an `observed:` timestamp) is no earlier than the implement stage in the cycle log and no later than the first `source` edit record recorded by the PostToolUse edit hook after that stage, compared at millisecond precision. Any malformed cycle-log line or unparseable timestamp on a relevant record grades `unknown`, never `pass`.
3. `reprove-red`: `odin reprove-red --base <base> --commit HEAD` on the Test Contract's
   test files says acceptable.
4. `reviews`: a review record (`reviews/*.json` in the slice's evidence folder) exists.
5. `commit`: the branch has a commit after the base.

## Design lesson: negative controls in a real codebase

A "no interactions here" negative set cannot be curated out of a living codebase: in
one cohesive app everything shares something, and a determined re-reader finds it. A
true zero-interaction fixture has to be constructed, which is what
`gen-zero-fixture.mjs` does (five modules from disjoint invented domains, with the
independence checked).
