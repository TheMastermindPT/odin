# Odin Commands Reference

Companion command reference split verbatim from `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md`.

## Runner Detection And Config

Each line names its runner: pytest, vitest, or Playwright for a spec that the
nearest `playwright.config.*` covers (inside its literal `testDir`, else its
folder). Playwright runs from the config's folder and writes its JSON report
through `--env PLAYWRIGHT_JSON_OUTPUT_FILE={report}`. When vitest could also run
the spec and the config has no literal `testDir`, the line stops before `--` and
a `runner ambiguous` diagnostic says why; no runner is guessed.
An optional `.odin/config.json` at the repository root overrides detection:
`{"version": 1, "runners": [{"match": "web/tests/e2e/**", "runner": "playwright", "root": "web"}]}`.
The first entry whose `match` glob (`*`, `**`, `?`, from the root) matches a test
names its runner (`vitest`, `playwright` or `pytest`) and the folder it runs
from (`"."` for the root). It only picks a known runner, never a command. A
file that is not valid JSON, has another `version`, an unknown key or a bad
entry makes `odin preflight` and `odin reprove-red` broken, naming the problem.
`"reprove": {"shadow": "two-sided"}` is still read and changes nothing: both
halves always run (**Both Halves Of A Red Proof**). Any other value is a bad entry.
`"run": {"max_features": 2}` is how many features `odin run` moves at once, from 1 to 4
(2 when left out); it is read from the main checkout. `"weekly_limit"` beside it lowers
that number near Claude's weekly usage limit: `{"steps": [{"from": 90, "max_features": 2}],
"ignore_if_reset_within_hours": 12}` is the default.
`"night": {"offer_from": "23:00"}` is the time from which the night is offered (**The
Night**); left out, it never is. `"max_trials": 3` beside it is how many slices a night builds
beyond what the developer approved, from 0 to 9. `"stop_at_week_percent": 80` (off when left
out) is the share of Claude's week from which a night starts nothing new. `"command_minutes":
120` is how long an `odin queue` of the night may run, from 1 to 720.
In a Python test file, Python's own `ast` decides where a test is, whether it
exists and whether it is skipped. `"facts": {"python": "<path>"}` names the
Python to use (from the repository root; inside the repository only an
untracked venv's). Left out, Odin looks from each test file's folder, in order:
`VIRTUAL_ENV`, `.venv` then `venv` up to the root, Poetry's venv, uv's
`UV_PROJECT_ENVIRONMENT`, then `python3`, `python` or `py -3` on PATH. A venv
must be uncommitted and hold a real interpreter. With no Python the old text
scanner answers and the preflight is `partial`, with `unchecked: <path>: python
unavailable: <why>; text scanner used`. A file Python cannot parse is
`unchecked: <path>: broken: <why>`, never a missing test.
`"facts": {"shadow": true}` (off when left out) also runs the text scanner and
logs where it disagrees with `ast`, every unsure or broken answer and one
summary line naming the Python used and why to
`<git-common-dir>/odin/facts-shadow.jsonl`. The preflight's output does not
change. JS/TS tests are read by ast-grep (0.23.1 or newer), and nothing stands in
for it: a slice with JS/TS tests and no usable ast-grep is `broken`, a problem of
the setup and not of the slice, and the line holds the reason and the install
command. Show both to the developer; never report the tests as missing or passed.
`"facts": {"astGrep": "<path>"}` names the ast-grep to use (from the repository
root); left out, `ast-grep`, then `sg`, on PATH. One inside the repository or any
of its worktrees, a dev dependency too, never runs. A JS/TS file ast-grep cannot
read is `unchecked:`, never a missing test: a pin in it, and an earlier slice's
test in it (with a Touches line or not), get a `reprove-pin:` line that runs on
the candidate, and `odin accept` waits for that recorded run. A test renamed
there needs the Touches line with its new title (`<old> -> <new>`) and the run
of the new one. When the run fails, fix the test or the code, or move the test
to a file of its own; an earlier slice's test stays, and the code ast-grep
cannot read moves out. When only the base could not be read, the candidate
decides: a test skipped or gone there is lost, one a condition may skip owes the
run, and any other needs a Touches line or the run. The shadow logs JS/TS tests to the same file.
`odin facts-sweep --lang js` makes the same comparison once over every tracked
JS/TS test file and writes nothing in the repository.
A Playwright config is not only `playwright.config.*`: any `*.config.*` file
named `playwright*.config.*`, or importing `@playwright/test` or
`@playwright/experimental-ct-*` for a value (`import type`, import text inside
a string, and `vite.config.*` or `vitest.config.*` never count), counts. Of the
configs in the nearest folder holding one, the one whose claimed folder holds
the spec deepest wins; two equally deep make the line ambiguous. A
config not named `playwright.config.*` is passed as `--config <name>` (`-c` on a
rerun line). Vitest gets `--config <name>` too when its default config leaves the test
out and one other `vitest*.config.*` of the folder includes it, read from their plain
`include` and `exclude` lists. When that cannot be told, a diagnostic says so and names
the configs. Run the line as it is: when its run at the base collects no test in the
file, `odin reprove-red` asks Vitest (`vitest list`, 2.1 and later) which other config
holds it. One does: the tests run with that one on both sides, and `ran with --config
<file>` in the summary and a diagnostic says so. Configs named for mutation runs
(`vitest.<name>-mutation.config.*`, `stryker`) are left out when another holds it. Several
do, or none: `the runner collected no test in <file>` names the options, and `--config
<file>` after `run` is then yours to add. A config that only the slice's commit has cannot
run the base. A
`describe("B1: ...")` title is never a test of B1: preflight
gives a `describe title ... is not a test` diagnostic instead.

## Config And Paths In A Linked Worktree

A linked worktree with its own `.odin/config.json` uses that file only. Without one, the
main checkout's config counts there, and every `odin` call that used it says so once in
`diagnostics` (`odin queue --mutation` on stderr). The two files are never merged. A
broken config in the main checkout is broken in the worktree too. When the main checkout
cannot be told (`git init --separate-git-dir`, a worktree of a submodule), one diagnostic
says so and only the worktree's own config is read.

- `review.cross` never comes from the main checkout: it is consent to send code to
  another model, and counts only where it is written. In a worktree without its own
  config, cross-model review is off, and the message says where it is on.
- `odin ratchet` with the main checkout's ratchets also takes its baseline when the
  worktree has none, and refuses `--update` there: run it in the folder it names.
- A relative `facts.python` or `facts.astGrep` is looked for in the worktree, then in
  the main checkout.

To change a setting for every worktree, edit the main checkout's file. A config written
in the worktree replaces it whole there.

A `.odin/` path that Odin prints works as an argument in the worktree: a file that is not
there is looked for at the same place in the main checkout.

## Diagnostics, Status, And Decisions

`odin init --suite "<command>" --write` sets `suite.command` to the command's words; init only proposes a detected suite (`data.suite`), never writes it. `data.tools` lists at most five optional tools that would help this repository and are missing, each with what it `adds`, its `install` command (or `page`) and the `folder` to run it in. Init installs nothing; run only what the developer picks.

`odin doctor`'s `data.tools` lists the optional tools, a project linter also from
a subfolder's `node_modules` (`folder` names it). Its `data.notes` is advice,
never a problem: a pytest `suite.command` that can only use one core, with the
command to use instead. Tests that share files can fail when they run at once, so
compare both runs before you change it.

A linked worktree reads its own `.odin/`. When its `.odin/artifacts` holds
nothing but reviews and validation reports, or nothing at all, the main checkout's
`.odin/` is read, and those reports count beside the ones there. When both hold a
feature of the same name and its files differ, a diagnostic names them; the
worktree's own is still the one read. A review or validation nobody can read is a
`reconcile` in `odin status`, and stops `odin next` once the slices are done. With
several approved slices, `odin status`, `--resolve` and `odin accept` name the
first unfinished one, as `odin next` does; in the fast lane they go past a built
slice only when its proofs are on record.

`odin doctor` checks the environment read-only: Node and type stripping, git
and the repository, `core.longpaths` (Windows), `core.autocrlf` (information),
the detected runners and their ambiguities, `.odin/config.json`, the Python
`.venv` and editable installs pointing outside the repository, and
`.odin-lanes.json`. Each `data.checks` entry is `ok`, `problem` or `unknown`
(never read as ok): all ok is `acceptable`, an unknown is `uncertain`, any
problem is `changes-required` (exit 1). A malformed config is a problem check,
not a broken call; `data.lines` holds one readable line per check.
`odin stats [--since <date>] [--branch <name>]` reports, read-only and without
judging, the cycle log's stage, cycle and waiting minutes per branch, run minutes
and brief sizes per agent, review yield per reviewer, and the mechanism-scout runs
and triage outcome (`fixed — mechanism:` versus `fixed — patch:`). A section with
no data is `unavailable` with its reason, never 0.
`odin scan --range <A..B | A...B> | --all | --staged [--audit [--audit-timeout <seconds>]]`
is the read-only secrets and supply-chain gate: secret and `lockfile-drift`
findings report only `{ file, line, rule_id, suppressed }` and never print a
matched value or line (`--range` and `--staged` check npm-family lockfile drift;
`--audit` opts into a local vulnerability auditor over the current lockfiles and
adds `advisory`, `severity` and `blocking`). Any unsuppressed blocking finding
(`high`/`critical` advisories, secrets, drift) is `changes-required`; an
`unreadable` or `too-large` (> 2 MiB) file or an `audit.status: "unknown"` run
is `uncertain`, never clean; a bad `.odin/config.json`, bad `--audit-timeout` or
unreadable `ODIN_PRIVATE_TERMS` is broken. `.odin/config.json`
`"secrets": {"allow": [{"path", "rule_id", "reason"}]}` marks accepted findings
suppressed (still listed); `unreadable` and `too-large` can never be allowed.
`odin status` prints a resume card (`data.lines`) and writes nothing: the branch
and HEAD, the current feature's intent and slices with their read-only approval
state, active flat briefs, the last stage on this branch, a pending handoff,
pending issue drafts and one `data.next` (`{ action, reason, target }`).
Missing data is `unavailable`, an empty answer `none`. It is a report, never a
gate: an ok run is always exit 0. A `next.action` of `reconcile` (something
broken or contradictory) is resolved before anything else; `handoff` is the
pending step the last stage handed on. `next` is a pointer, never proof; the
gates above still decide.

`odin status --all` prints a read-only fleet view across every worktree (`git --no-optional-locks worktree list --porcelain`), resolving `.odin/` from the main checkout when a linked worktree has no `.odin/` work of its own while keeping unreadable, bare, or prunable worktrees visible as `unknown (<why>)`. A row shows a feature only when its branch is named by `intent.md`, a slice's `build_branch` or a slice's acceptance record, so a detached worktree shows none; plain `odin status` and `odin board` keep the most recently changed feature as a fallback, for context only: when no feature names the branch, its step is never the next one, and neither is that of a flat brief that names another branch. On a detached HEAD the next action is `checkout` (check out the branch of the feature), unless something has to be reconciled first. A feature no row shows, unless every slice is accepted or done, is listed once in `fleet.untied` and named on the fleet line (at most five) with the hint to record `build_branch` in its slice. An unfinished or unapproved flat brief belongs to the row of the worktree on the branch it names; with no worktree there, it is listed in `fleet.untied_briefs` and named on the fleet line, and one that names no branch stays on the row of the worktree that holds the `.odin/` folder. Per worktree it reports `waiting_on`, who moves next (`human (asked <age> ago)` when a question asked in that worktree is open, which only its asker, a session or one of its subagents, ends (an edit, a stage, the end of its turn or, for a session, a `/clear`), or `human` with a `reason` and no `asked_at` when a slice awaits acceptance, its acceptance is `void`, or the next step is to `approve` or `re-approve` a file, else `lead` on a pending handoff or a `reconcile` targeting `.odin/artifacts/**`, `.odin/decisions/**`, `docs/maps/**`, `docs/spec/**`, or `docs/adr/**`, which comes before a `void` acceptance, else `agent` with the step as its `reason`, `none` when nothing is in progress in that worktree, or `unknown` with the reason when what decides it cannot be read), offline `behind_base` against `@{upstream}`, else `origin/HEAD`, else `main` (always naming the compared ref, listing target-changed spec, brief, and decision paths since merge-base, and noting `fetch to see newer remote changes`), and `rebase` (`ready`, `blocked (<files>)` only when a dirty or untracked file also changed on target since merge-base, or `unknown`). Across the fleet it flags concrete write-set overlaps between branch-owned active slices (`current_by: "branch"`) and brief drift where distinct worktrees hold different `intent.md` hashes for the same feature. `odin status --brief` prints a deterministic 4-line summary for Lead and worker handoffs: (1) branch, short SHA, and dirty counts; (2) latest `preflight` and `reprove-red` verdicts from `<git-dir>/odin/verdicts.jsonl` (marked `stale` when `HEAD` moved past the recorded commit, `(pin)` for `--expect green`, `unavailable: no verdict recorded` when absent, or `broken: <why>` when unreadable); (3) committed touched-file count and top 3 paths since merge-base (or `unavailable` with no base ref or commit); and (4) `next` action, `decisions` count since the brief last changed (with a `(N unreadable)` suffix when corrupt log files were skipped, or `broken` when the log home cannot be read), and a warning when any approved file has `provenance: "none"`. Passing `--all` and `--brief` together is broken (exit 2).

`odin decide --target <artifact path> --choice "<text>" [--rejected "<text>"]... --owner human|lead --source "<where it was said>" [--cites <path:line>]...` records one durable feature or slice decision as an immutable dated file under `.odin/decisions/log/` (conflict-free across parallel worktrees, separate from standing decisions in `.odin/decisions/<key>.md`, so it never touches `CLAUDE.md`, never suppresses architectural-review findings, and never runs `regen-decisions-index.mjs`). When `.odin/decisions/log/` is gitignored in a linked worktree, `odin decide`, `odin packet`, and `odin status --brief` share one log home in the main checkout so decisions stay visible across worktrees. `--target` must name an existing file under `.odin/artifacts/**`, `docs/spec/**`, `docs/adr/**`, or `docs/maps/**`; `--cites` entries use `<repo-relative-path:line>`. It is a judging command: exit 0 (`acceptable`) writes the decision; exit 1 (`changes-required`, nothing written) blocks `--owner human` when no fresh human answer is recorded in this worktree (`last-answer.json` within 15 minutes) or when any field triggers the secret gate (including `ODIN_PRIVATE_TERMS`, reporting `{ field, rule_id }` only, never echoing matched text); exit 2 (`broken`, nothing written) reports bad arguments, missing or disallowed targets, malformed cites, or unreadable git state. Use `--owner human` only in the session and worktree where the human actually answered: a lead or coordinator relays human decisions or logs its own coordination choices with `--owner lead` and never fabricates `--owner human` on another agent's behalf. Logged decisions feed `odin packet` in `build`, `intent`, and `candidate` modes (Section 4 "Decisions touching this slice", which prints `- not available: unreadable decision log file(s)` rather than `- none` when corrupt files were skipped, and Section 6 "Already rejected" memory, matched by `--target` and `--cites`, even before code files are touched) and `odin status`; `odin packet --mode scout` never reads `.odin/decisions/log/` so mechanism scouts stay unanchored.

## odin Problems

When a problem lies in odin itself, not in the project being worked on, draft an
issue for odin's own repository and carry on with the task:
`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/odin-issue.mjs" draft --trigger <broken|rejected-prompt|contradiction|judgment> --component '<skill, helper or hook>' --title '<title>' --what '<what happened>' --repro '<minimal steps in a throwaway repository>' [--diagnostic '<diagnostic text>'] [--command '<the command line that broke>'] [--files '<repo-relative paths>']`.
`--command` and `--files` go only with `broken`: they feed the draft's regression
fixture skeleton, and what they leave out the skeleton marks TODO. A file named by
`ODIN_PRIVATE_TERMS` (one term per line, `#` lines comments) lists more terms to redact; an unreadable
one makes the draft broken.
Single-quote each value: single quotes are literal in Bash and PowerShell, so a
`$` or a backtick in the text never runs; write a single quote inside a value
as `'\''` in Bash or `''` in PowerShell.
Use `broken` for an odin helper's or hook's broken diagnostic, `rejected-prompt`
when the developer rejects an odin approval-hook prompt as a false prompt (no
hook sees a rejection, so record what the session showed), `contradiction` for
two odin rules that cannot both hold, and `judgment` for any other odin problem
you judge real (the draft says agent-judged).
Drafting is local; filing happens only through `/odin:issue`, after the
developer approves the exact text. A draft never carries project code: describe
odin's behavior and a repro outside the
project; the helper also replaces project paths, the branch, the project's
remote and secret-like values with placeholders. A `odin-issue: broken:` answer
is reported, never dropped. Name a new draft in the closing message.

## Slice Acceptance

`odin accept <slice-file> --commit <sha> [--check [<slice-file>]...] [--evidence <path:line>] [--unproven "<why>"]` records that the developer accepted a built slice at that commit, right after the human checkpoint (`briefs-and-approvals.md`, **Slice Candidate Acceptance**): exit 0 `recorded`, exit 1 `refused` (no approval of the slice's contract holds, its `build_branch` is no local branch that holds the commit, or the proof record lacks a passing preflight or a proven red or pin: `data.owed` names each with its command in `run`, or in `settled_by` the place, from 0, of the one whose command makes it too; or the developer gave no yes to Odin's question for this slice at this commit: `data.question` is that question), exit 2 broken, or a proof record that cannot be read. `--check` gives the same answer before the question (`ready`, exit 0, with the question in `data.question`) and records nothing; with several slice files it prints one question for all of them. Ask it as it is given (`briefs-and-approvals.md`, **The Question That Records**): a yes to anything else records nothing. `--unproven` is for a proof that cannot be made here, a red whose test is right to pass without the slice's code and cannot be written to fail there, or one whose test cannot pass on this computer (it needs a database or service that is not here): it prints the question that lets the developer accept without it, and records only on that answer. With or without `--check`, a question too long for the dialog is shortened and its whole list written to `<git-common-dir>/odin/unproven/`; exit 2 says what to repair when that cannot be written. `--evidence` is only for an acceptance given before records existed: it names the written line that shows it. `odin status` then shows each slice as `accepted`, `awaiting`, `void` or `broken`, or with no acceptance state when there is none to show; a `broken` one makes `data.next` a `reconcile`. `odin status --resolve` matches the current branch against each feature's `intent.md` and its slices' `build_branch`.

What an accepted slice stands without is said by `odin status` (in its `slices:` line), by
`odin next` once the slices are done (`accepted: <slice> ...`): `without proof of <what>:
<why>`, as its acceptance records say it; an older gap stays told after a fix round. An
accepted slice is never judged again, and nothing is said when no record names a gap. The
Evidence Card has only how many and their names, never the reason, since it is public. Tell
it; never ask the developer about that acceptance again, and do not try to prove it
afterwards (`/odin:validate` alone tries a `without proof of` gap once more).

## Proof Record

Each judged `odin reprove-red` and `odin preflight` run, including the re-proofs
`odin evidence --reprove` runs, appends one line to its worktree's file under
`<git-common-dir>/odin/proof/`. The line names the slice and, for each named
test, its behaviour, bucket and green half. The files sit in the shared git
folder, so they survive `git worktree remove`, and `odin clean` never sweeps
them. They are local only. Only these commands write them; an agent never edits
them. A failed append adds a `proof not recorded:` diagnostic and never changes
the verdict.
`odin proof show [--feature <name>] [--slice <id>]` prints one row per
behaviour, from the newest line that names it. A red row is `red proven` when
its test is `failed` or `failed-import` on the base (or `mixed` with `red_cases`) and passed on the commit,
`not-green (<why>)` when it did not pass there, `unsure (<why>)` when nobody can
tell, and `not-red (<bucket>)` otherwise, with the red cases and the reason for a `mixed` one; a refactor pin row is `pin proven` when
its test passed, else `not-green (<bucket>)`. A broken run reads
`broken (<summary>)`, an uncertain one `unsure (uncertain)`, a line written by
an Odin of unknown version `unsure (odin version unknown)` and a test with no
bucket `unsure (no bucket)`. A proven red row
adds `green green`; one recorded before both halves were asked for stays proven and
adds `green owed` or `green unsure`. A
test no contract ID titles is its own `unmapped <test>` row, always unsure.
Exit 0 only when every row is proven, every red row is green and nothing is
unmapped. Exit 1 for any other row, or `proof: none recorded` when nothing is
recorded yet or nothing matches the filter. A line that cannot be read or comes
from a newer Odin, a file or folder that cannot be read, or a link in their
place is broken (exit 2), never `none recorded`. Odin never rewrites a line, so
a torn line stays until a person repairs the file.
Exit 1 is information: report the rows; `green owed` clears when the red is
proven again. On exit 2, show the diagnostic to the developer and never
edit the file.

The review record sits beside it, in `<git-common-dir>/odin/proof/reviews/`. In
candidate mode `odin packet`, and `odin fix-packet` with `--out`, write one line for
the packet they build. A hook writes one line for each report of `slice-verifier`,
`artifact-code-reviewer` and `artifact-coverage-reviewer`, read from the
`odin-review:` line that ends it. The lines hold hashes, fixed words and counts, never
a finding. An agent never writes or edits them. A packet that could not be recorded
adds a `packet not recorded:` diagnostic, and its reviews then read as missing.

## Both Halves Of A Red Proof

`odin reprove-red` runs the tests on the base, and when one is red there, once more
on the slice commit, in a clean copy of it. Each red test has its own `green` in
`data.tests`: `green` (it passed), `fails` (it failed, its file did not load, or the
report holds no such test) or `untold` (it was skipped, or the run did not finish or
left no report), with the reason and the way on in `green_why`. One `fails` makes the
proof `changes-required`, one `untold` makes it `uncertain`. `data.green` holds that
run's log. A run that names no test is `green` only when its report shows, for each test
file the slice changed, a passed test and none skipped or failed; else it is `untold` and
names the files: name the tests with `--test`. With `--repeat 2` there are two more runs,
not one. A refactor pin has no second half.
The clean copy holds only what git holds, so a test that needs an ignored file, a
build or a service fails or is skipped there: make it in the command (**Re-proof Links
And Follow-Up Runs** shows the form), or run it where it can pass. Where that is not
possible, only the developer accepts without it (`odin accept --unproven`).
A Playwright test whose app or browser never started is never red: the run is `broken`
with `cannot be proved here: ...`. An Electron test says that before any launch when git
ignores the app file it starts and the copy has none. Its windows open on the desktop of
whoever runs it: preflight and the command say so first, so ask before you run it while
the developer works.
When neither the command (`--workers`, `-j`) nor the Playwright config says how many
browsers run at once, and little memory is free, `odin reprove-red` starts fewer than
Playwright would and says `ran with <n> browser workers: ...`. The tests and what they prove
are the same. To choose yourself, set `workers` in the config.

A row added to a test table (pytest's parametrize, `it.each`, `test.each`, a title made
in a loop) is proven by the run of the whole test, never by a run of the row alone. The
test is `mixed` on the base, and counts as red there when each case is a row of that one
test, at least one failed and all the others passed. Then every case has to pass on the
commit, the red ones among them. `data.tests` names each red case with its first failure
line in `red_cases`, and `odin proof show`, `odin next` and `odin accept` repeat them
(`red in 1 of 3 cases: ...`). Read them: when an old row is red there and the new one is
not, the new row proves nothing. With `--repeat 2` the same cases have to be red in both
runs, else the test is `flaky`.

Any other mixed result is not red, and `mixed_why` says why and what may help: a case
skipped on the base, a title in several describes (also one `describe.each`), two results of
one name (a Playwright test in two projects: name one with `--project=<one>`), or a JS/TS
case that another test of the file may have made, one called through a name Odin does not
know (`dbTest(...)`) included. For pytest it also gives the red case as a Test line can name
it (`test_x[c]`), a contract change the developer approves. When the red cases pass on the
commit and no case fails there, the developer may accept it with `odin accept --unproven`.

`odin next` and `odin accept` ask for both halves. A proof recorded by an older Odin
counts as it did; the next `odin reprove-red` of that test asks for both. A recorded
full-suite run never stands in for the second half: its record does not say which
tests ran.

## Several Tests In One Call

`odin preflight` prints one `odin reprove-red` line for all the tests of one JS/TS file
that the same run proves, and `odin next` and `odin accept` do the same for those still
owed. Vitest, Jest and Playwright run the whole file for one test anyway, so one call
gives each test the result it would have alone. Each test has its own entry in
`data.tests` and in the proof record. The verdict is the worst of them, and the summary
names the tests that are not proven (at most five): judge each test by `data.tests`. The
others keep their proof.
Tests with another base, runner, run folder or option are in lines of their own, and so
is each file and each pytest test. Never join those by hand: a pytest test beside others
can pass only by what another one left behind, in either order. So a Python call that names
more than one test, two cases of one table included, is broken: nothing runs, nothing is
recorded, and the call to make for each test is printed. To prove a whole table, name its
function once.
An option (`--support`, `--env`, `--timeout`) goes on the whole line, and first, before
`--commit`: behind `--` it goes to the test runner. A build goes into the command, which
is what follows `--`. When the file does not load because it imports a new helper, every test of it needs that
`--support`. Split the line only when the option must not apply to some of its tests,
such as a test that is red only without it: give those a call of their own.
A broken call (a timeout, a crash) proves none of its tests and records none as red or
passed. Run the same line again, with a higher `--timeout` when the file needs it. One
call for each test would make the same run of the file, so it helps only with a
narrower command of your own. A long list of titles is split over several lines, so
that Windows can start each one.

## Re-proof Links And Follow-Up Runs

`odin reprove-red` refuses a `--link` folder whose package holds a tracked
install input (manifest, lockfile, package manager config, `patches/`,
`.python-version`) that differs between the base and the working tree. The call
is broken before anything is built, with `dependencies changed: <path>; --link
<folder> is unsafe at this base`. Where only the commit differs, the run there is not
made and the proof is `uncertain`, with the same words `at the commit`. Drop that `--link` from the preflight line and install in the
command. The runner runs without a shell, so wrap it:
`-- sh -c '<install> && <runner> <args> "$@"' sh {tests}`. `{report}` is filled
in inside the quoted string; put it in double quotes there (`"{report}"`), or a
Windows path loses its backslashes. `{tests}` expands only as its own word, so
it goes after `sh` and reaches the runner as `"$@"`.
A run that changed a linked folder is broken too, naming what changed; the
folder is not restored. Reinstall it in the working tree, then re-run that call
without `--link`, as above.

When a `red (import)` run stops before other files' named tests, `odin
reprove-red` re-runs each such file's tests in a run of its own (at most 10
files; a diagnostic names the rest), lists them in `data.follow_ups`, keeps each
run's diagnostics under its file and judges each test by its own run. A broken
follow-up run makes the whole re-proof broken. A refactor pin gets no follow-up
runs. A `data.rerun` line left is a test still unavailable after its own run,
one past the 10-file limit, or any unavailable test of a refactor pin.

When slices are stacked on one branch, or a slice file holds several contracts,
the commit alone cannot say which slice a run proves. Put `--slice-file <path>`
(and `--slice <contract id>` when the file holds several) before the preflight
line: `odin reprove-red --slice-file <path> <preflight line>`. The call stops as
broken before it runs when the file does not hold that contract, or when the
commit is neither the slice's accepted commit nor its candidate (for a flat
design, not the head of its `branch:`). Fix the flag or the commit it names; never
drop the flag to get past it.

Only tests added or changed since the base stand for a new behaviour when found by
behaviour ID alone. `odin preflight` checks each behaviour-ID match against the base
(following renames, and counting enclosing skips, marks and tables): tests unchanged
since the base are named in diagnostics and left out, and tests it cannot decide (such
as a file unreadable on one side, a repeated title, a table held in a variable, or a
test built by a loop or callback) stay and are listed in `data.unchecked` (never a
clean preflight). `odin reprove-red` returns `uncertain` (exit 0, never proven, with
`data.unchanged_red`) for a red resting on tests unchanged since the base. When an
unchanged test genuinely proves the slice (for example through a changed helper or
fixture), the way out is a titled `Test:` line in the slice's contract (`` `title` in `file` ``);
a whole-file `Test:` line does not clear it.

Behaviour IDs start again in each feature, so tests of another slice merged after the base
can carry this slice's IDs. A test unchanged since a commit at which the developer accepted
another slice is that slice's, and is not asked for here. One line per slice says how many,
and `data.other_slices` lists them. A test this slice changed after that stays owed, and so
does one named on a `Test:` line. The acceptance does not count when its commit already
holds work of this slice (its `Odin-Slice:` trailer, or its own acceptance). A test file
changed before it by a commit whose trailer names no slice accepted by then, or a test that
cannot be compared, leaves the test owed, and a line says so. So keep the trailer in every
commit of a slice.

## The Developer's Decisions

Plain `odin status` lists the developer's recorded decisions about the current feature, newest first, at most five with a count of all: `odin decide --owner human` entries, and approvals and acceptances with a human answer. Decisions of one kind that came from one answer are one row. Read these lines before you ask the developer something again. `noted` is the text the session wrote, not a quote; `last answer` is the latest answer when it was recorded, which may be to another question; typed words are never kept. `changed since`, `void`, `approved copy gone` and `replaced later` mean the decision no longer holds as it was given, and `state unclear` that this cannot be told: do not rely on it.

## Next Step

`odin next [--feature <slug>] [--slice <id>] [--brief <path>] [--suppose-accepted] [--suppose-approved <slice>]... [--suppose-trial <slice>]...` names the one next
step for the work on this branch, with the record that decides it
(`data.reason`, `data.gate`). It reads files and records only and writes nothing.
`data.night_lead`, there after a night only, says what the slice does and how to try it: begin
the question with it. `data.decision_notes` lists what the proofs cannot settle: put each sentence, word for
word, in the question that asks the developer to accept.
Claude Code refuses a question that is too long, so keep every one under 1,600 characters.
When the sentences do not fit, show them all in a message before the question, and say in
the question how many it leaves out. A question of `odin run` that leaves some out names
the command that lists them: run it and show the list before you ask.
State `contract-invalid` comes before the approval of a feature's file: `odin approve
record` would refuse one of its contracts, as `data.reason` says, so a session repairs it
before anyone is asked. `odin status` and `odin board` say the same.
Run it when you pick up work, or when you are unsure which stage comes next. The
exit code says who acts:

- **Exit 0:** the work can go on. With `data.who` `command`, run the odin command
  in `next`. With `agent`, `next` is the skill that comes next: start it as its
  stage's closing message would, and keep every question that skill asks.
- **Exit 1:** a person acts. `next` is `none (<what to decide>)`: show it with
  `data.reason`, ask, and stop. It is never permission to go on, and an agent
  never accepts, approves or decides in the developer's place to clear it.
- **Exit 2:** it cannot tell. Show the diagnostics; `next` says what to settle.
  Never pick a step yourself instead.

After a step, run it again. If `next` is the exact same text although that step
succeeded, stop and report it (**odin Problems**); do not repeat the step.
A `handoff: says <x>; records say <y>` diagnostic compares the text only. When both
name the same stage for the same work, take the handoff's call, which carries more
arguments. When they name different stages or different work, show the developer
both and ask. On exit 1 the stop above holds, whatever the handoff says.
In the normal lane, once a slice's gates pass, `data.state` comes from the review
record. `accept-owed`: every reviewer reported 0 blockers on this commit, or on an
older one when only tests, documents and `.odin/` changed since (the files no reviewer
read are named). `review-or-accept`: anything else, with what is known, such as the
reviewer that is missing, a blocker, or the production files that changed. A blocker
that a result line counts stays with its commit until there is a new commit, and one at
another commit of the slice counts until a later clean review by every reviewer. A
blocker told only in prose, under a line that counts none, is not seen. Both states
are the developer's decision, and "0 blockers reported" never means that the code has
no errors.
It asks about what no record shows: whether more slices come, a flat design's
acceptance, and which commit a validation checked
(`data.state` `pr-confirm`; once the developer confirms, `/odin:pr` still checks
that commit itself). It also asks between fast slices (`continue-or-accept`),
because a raised lane can be prose it does not read. Whether more slices come it
reads in `later_slices` of `intent.md`: while that names a slice with no file, the
step after the accepted ones is `/odin:design <intent> <id>` (`slice-owed`), and it
asks only when the field is missing, empty or used up. An `/odin:implement` run
already authorized for the next fast slice follows **Lanes** and does not need
`odin next` there.

A slice that only a deep-review fix commit voids holds no other slice back: the next one
starts at the fix commit, and a diagnostic names the acceptances that wait. After the last
slice `accept-again` asks for all of them in one question; then run `odin accept` for each
at the commit it names.

`slices-apart` (exit 1) means that the checked-out branch does not hold the commit of
every finished slice, so a review, a validation or a pull request would leave work out.
`next` names each missing slice and its commit. The developer checks out the branch that
holds them all, or has the missing work merged into this one. When that work was already
merged another way, as by a squash, its old build branch has to be deleted first: show
that, and never delete a branch or merge without their answer.

In a repository that tracks `.odin/`, a commit that only adds records there makes no
review, validation or proof old: it changes nothing outside `.odin/artifacts/`,
`.odin/evidence/`, `.odin/decisions/log/` and `.odin/maps/`, changes no contract text,
carries no `Review:` trailer, and is neither a merge nor empty.

Merge the target branch into the feature only between slices, when every built slice is
accepted. A clean merge costs nothing: no proof or acceptance gets old. After a merge that
a person solved by hand, the full suite must pass once, at the merge or on a commit above
it. `odin next` names that run (`suite-owed`, `odin queue -- <suite.command>`), and `odin
accept` asks for the same at a commit that holds the merge. Run it from the top folder with
a clean work tree: the reason names each run that does not count and the files not
committed. When the suite fails (`suite-failed`) there are three ways on. A slice's code
was lost: repair it with `git commit --amend` or in a commit on top. The computer or the
environment was the reason: run it again. The test is red on the target too: `odin accept
--unproven "<why>"` asks the developer. Accepted slices stay accepted. The next slice
starts at the newest merge of the target, or at a commit above one where the suite passed,
that no commit of its own comes before: one with its `Odin-Slice:` trailer, or, on a branch
without such trailers, one that changes its test files.

The suite does not miss a test that the merge lost. So `odin next` and `odin status` name
the slices' test files that are gone or changed there, until validation passes: compare
them. With no `suite.command`, or with a broken record of its runs, a diagnostic says which
it is and nothing stops; validation runs the suite anyway.

## Running The Steps

`odin run [--feature <slug>] [--worktree=<path>] [[--answer-to=<id>] --answer=<text>|--answer-file=<path>] [--language <name>] [--max-steps <n>] [--dry-run] [--log <file>]` does
those steps in a linked worktree: each odin command there, each skill in a fresh Claude
session without a window, until a person acts. After an accepted slice it
goes on with the design of the next one that the intent names in `later_slices`. What a
session does, asks or fails at, and which base counts when `origin/HEAD` and `main`
differ, is printed where `odin run` runs, so the developer never opens another window.
It never approves, accepts, answers, pushes or opens a pull request. `--dry-run` only names the
first step. While `odin night` is on it goes on where it would stop by day, and
`--max-steps` is 500 unless given (**The Night**).

**When the developer asks you to run it**, this conversation is their window:

1. Start `odin run --language "<name>" --log <file>` as a background Bash call, with a new
   file outside the repository each time, and wait for its end. `odin run` exits at each stop
   and the end of the background task wakes this session, so do not attach Monitor or poll
   the log; read the log only when the developer asks how it is going (and once the run
   ends). Never run it in the foreground: a step can take an hour. Do not do a step
   yourself meanwhile. The language is the one the developer writes in, or that of their
   latest messages when they use two. The worktree keeps it until you give another, and
   its sessions ask and report in it; code, documents and commits stay as they are.
2. When the developer asks how it is going, or when the run ends, read the log and report
   in a few words what ran, where it stopped, or any failure. The `·` lines are the
   session's own words: pass on what matters.
3. When it stops with an `ODIN-QUESTION` line (`data.stopped` `question`), call
   AskUserQuestion with that JSON at once, unchanged; when that tool does not take it,
   ask the same words in its form. Then start
   `odin run --answer-to=<id> --answer="<their answer>"` the same way, with the id that
   the stop printed (`data.id`). For one question the answer is the label they picked. For
   several it is one line for each question: its `header` or its whole text as the stop
   printed it, then `: ` and the label, as in `Scope: Both games`. Words that they typed
   instead go on that one line too, as they said them. Any other form is refused (exit 2)
   before the session gets anything, and the refusal prints the lines to fill in. The id
   takes the answer to the session that asked, from any checkout of the repository; the
   developer never has to type or see it. Never answer for them, not even with the
   recommended option. From PowerShell or cmd, an answer of more than one line goes in a
   UTF-8 file outside the repository: `odin run --answer-to=<id> --answer-file=<path>`. A
   call with a line break in it is refused there, and nothing runs.
4. When it stops for a decision (exit 1), ask it here the same way, and give the answer
   with the `--answer-to` command that the stop prints: until then `odin approve record`
   and `odin accept` refuse it. An approval question names every file that a yes covers:
   record each one that waits. Do what they decide with the command or skill that records
   it, then start `odin run` again without being asked.
5. On exit 2, or `nothing changed`, show what it printed and what you would do. To let
   that session go on, use the `--answer-to` command that the stop prints.
6. When the developer wants to change the contract during a build, let the run reach its
   next stop. Do `/odin:revise` with them here, in that worktree, and record the approval
   of every changed file before you go on: an answered session builds at once and does not
   look at approvals. Then give the open question its answer in the form of step 3, and as
   the last line, word by word:
   `The contract changed: read the changed files again.` (Beside any other extra line the
   choice is not kept as theirs, or the answer is refused.) When the question asks to accept the slice, the answer is
   that changes are requested, never Accept: that commit was built under the old contract.
   When the stop is no question but the acceptance, do not accept it either, and do not
   start `odin run` yet, since the gates of the old commit still count: run
   `/odin:implement <slice file>` first.
   A new approval of a slice file makes an acceptance of that slice void; one of
   `intent.md` voids none.

**The log of a run.** `--log <file>` goes with every call of `odin run`. The file gets all
that the window shows, line by line, as UTF-8. When the run is over its last line is
`ODIN-RUN-EXIT <code>`: the exit code, or `130` when the run was cut off (Ctrl+C, a closed
window or a kill); the line before that says whether a session goes on and how to follow
it. Name a file that does not exist yet, a new one for each call: a path that is there, a
folder that is not, and a path in the working tree that git does not ignore are refused
(exit 2, nothing started). To follow a run, wait for a line that begins with
`ODIN-RUN-EXIT `, and look at the exit code of the call too where you can: a refused call
may leave no log, a run killed in the instant its log is made may leave it empty, and no
last line comes when every process is stopped at once, as when the computer turns off, or
when the file cannot be written for 30 seconds after the run.
On Windows read it with `Get-Content`: `[IO.File]::ReadAllText` fails while the run works.
In PowerShell never pipe the run through `2>&1 | Tee-Object`: Windows PowerShell 5.1 shows
every line in red as a false error and spoils accented letters.

`odin run --questions` lists every open question of all worktrees, oldest first, with its
id, and starts nothing. Use it when you do not know what is open, such as in a new
window, and ask about one worktree at a time. When an answer is refused, nothing was sent:
read that list, and never send the answer to another id. When a stop says that the answer
did not reach the session, give the same answer again to the id it prints; do not ask the
developer twice. A row that it cannot tell (exit
2) may hide a question: say so, and never call it "no open question". An `--answer` without
an id works only for the one open question of the repository, asked in this worktree.
A `Waiting:` line (`data.elsewhere`, exit 1) is a question that another window asked in
that worktree: it is answered there, or, only when that window is gone, its marker, which
the line names, is deleted. When a branch was renamed and its feature is not merged yet,
`odin run` and the list print one line with the command that gives the branch its old name
again: it stops nothing, so tell the developer and go on.
An answer to a decision of `odin run` counts for 15 minutes: after a longer wait, a usage limit included, ask the
developer again before you record an approval or an acceptance. It also counts only for
the contract text, or the commit, that it was asked about. When `odin approve record` says
that the contract changed after the answer, or `odin accept` that the commit is not one the
answer was about, nothing was recorded: start `odin run` again and ask what it asks then.
Do the same after any other answer to a decision than the yes, such as "Request changes":
both commands refuse until a newer yes, given to `odin run` or to the question that they
print (`briefs-and-approvals.md`, **The Question That Records**).
When a kept answer takes the place of an earlier one, the call says so: tell the developer.

A question that the project gives to its tech lead is no work
for the developer or for you: the session asks the lead's session itself and waits up to
ten minutes. `odin run` finds it: the one open session in this repository, in any of its
worktrees, with "tech lead" in its name (`/rename <project> tech lead`, once), in the
same permission mode. With none or two, or with no answer, the question stops the run
like any other and says whom it was for.

**Exit 1:** a person decides or answers, the last step recorded nothing (`nothing
changed`), or `--max-steps` (10) ran. **Exit 2:** it cannot tell, or a session failed.

**Several features from one window.** Start each with `odin run --worktree=<path>` from
the main checkout, as its own background call; from another linked worktree it refuses
and names the main checkout. Every line begins with the feature and slice it is about.
Before a start it may print what the maps say can run now; that is advice only. No more
than `run.max_features` run at once; one more is refused, naming those that run. Ask one
question panel at a time, the oldest first, and never put two features in one panel. A
stop for a decision (accept, another slice or finish, approve) has an id too: ask its JSON
with its `header` kept as the id and its option labels (`1. Accept`) unchanged: translate
only the question and the option descriptions. A changed label counts as no decision. Then give the answer with
`odin run --answer-to=<id> --answer="<label>"` (when two features share a branch, add
`--feature <slug>`, as in `odin run`). When the developer picked `2. Request changes`, always
add their own words (`--answer="2. Request changes: <their words>"`): a night makes that
change. When they did not say what, ask them at once, before anything else; `NEEDS WORDS` in the
output says the same, and the same call with the words adds them. That keeps it for that worktree's feature
only; then carry it out (for example `odin accept <slice-file> --commit <candidate_revision>` in the main checkout)
and start that worktree's `odin run` again. When the window was closed, `odin run
--questions` lists what waits, then start each run again. An overlap row with `answered:
One after the other` is settled: do not ask it again while that feature is at work,
unless the developer wants both at once. When the list cannot tell which of two features
on a branch owes a decision it says so (exit 2): run that one with `--feature <slug>`.

**Claude usage limit.** When a turn hits it, the run prints when it goes on, sleeps, then
tells the same session to continue; each run waits on its own. Any limit that says when
it resets counts, also one of a single model. When the reset time cannot be read, the run
says so and tries again every 15 min, for up to 12 h. It stops instead when the
reset is more than 12 h away, or when the limit came back 3 times in a row: start it
again after the reset it names. A waiting run still works, so leave it unless the
developer asks. Each turn's end says its tokens and the feature's total, or "usage unknown".

**Near the weekly limit.** From 90 percent of the week's Claude usage at most 2 features
run at once, unless the week resets within 12 hours (`run.weekly_limit`). A new
feature over that number is refused like one over `run.max_features`, with the share used and
the reset. A step that was started always goes on, also after an answer or a usage limit;
before the next one the run may print that it waits for a place. That is
waiting, not a hang: leave it. When the usage cannot be read, the run says so once and only
`run.max_features` counts.

**Interrupted session.** When the newest session ended without finishing its step (the
process died, a Claude error, or a usage-limit wait ended or given up), `odin next` still
names the same step (even when an `odin` command, such as a failed preflight, ran since),
and the session did some work (used a tool or got a developer answer; a session that only
spoke or never reached Claude asks nothing), `odin run` stops (exit 1, `data.state`
`interrupted`) with a normal decision and its id. Ask its JSON as given with `header` kept
as the id and its option labels unchanged (`1. Resume the session` and
`2. Start the step anew`, or `1. Start the step anew` and `2. Not now` when the session's
transcript is gone), give the answer with `odin run --answer-to=<id> --answer="<label>"`,
and start `odin run` again: the next run carries out the choice itself, so do nothing else
and never clean the worktree yourself. A label that is no choice prints
`NO CHOICE: ... is still open`: nothing was chosen, so ask again with the option labels
unchanged. When a chosen resume never reaches Claude, the next `odin run` asks again under
a new id (noting that the last try did not reach Claude): ask it again with that id. After
this choice, an earlier answer that the ended session had not recorded is asked again: ask
it again and never reuse the old one. An
unreadable transcript folder or answer file stops `broken` (exit 2) and starts nothing.
Without a Claude window, only `odin run --answer-to=<session>.<turn> --answer="go on"`
works to resume the session (printed on both the live stop and `--dry-run`, when the
transcript is present; once an `odin` command ran after the session ended, it can be
answered only while `odin next` still names its step); starting the step anew is taken
only from a Claude window.
`odin run --dry-run` names the interrupted session, why it ended, and both ways on (or
only starting anew from a Claude window when the transcript is gone).

**Uncommitted work from another window.** Before `odin run` starts a new session in a
worktree with uncommitted files that it has no record of leaving, it stops (exit 1,
`data.state` `uncommitted`) with a decision and its id. Ask its JSON as given, with the
`header` and the labels `1. Go on over this work` and `2. Stop, I finish it first`
unchanged, and give the answer with `--answer-to`. After the first, start `odin run`
again. After the second it prints `STOPPED:`: start nothing until the developer says the
work is finished. Never pick for the developer, and never commit, stash or delete the
files yourself. The answer counts for those files, that commit and that step: a new or
removed file asks again, saving a file does not. Ignored files and `.odin/` do not count.
An interrupted session's question names such files too, and either choice goes over them.
Files that another window writes while a session works, or before the next `odin run`
after one that was cut off, cannot be told apart: keep one window per feature.

`odin overlap [--worktree <path>]...` says which features in linked worktrees may run together: `depends` (the map says one needs the other: refused), `shared-source`, `shared-guides`, `clear` or `unknown` (no approved slice yet, or files it cannot all tell), with a trial merge of the two branches; it changes no file. Exit 1 for `depends`, shared source files or a conflicting trial merge. Before a feature's first step beside a feature at work, `odin run --worktree`:
- stops on `depends`, and nothing starts (`odin run --questions` lists it as stopped with the reason);
- stops on shared source files or a conflicting trial merge, ending its plain output with the question, its options, its id, how to go on, and the `ODIN-QUESTION` line (`odin run --questions` lists it with kind `overlap`): ask it unchanged in the window's own panel with its `header` kept as that id (never with `--answer-to`), then start `odin run` again; only the developer's own "Start anyway" starts it;
- else starts and prints one line naming the shared files. Later it only reports: after a new approval, pairs that are not clear; after an accepted slice, a trial merge that turned to conflicting.

Another started feature that waits for an answer or for the usage limit still counts for this
check, though it takes no place of `run.max_features`. It counts until its slices are
finished, its worktree is removed or is on another branch, or, for `depends`, the map calls
the needed item `done`. A waiting feature that needs this one does not refuse the start,
but shared source files and a conflicting trial merge are still asked about. While its worktree is on no branch, as in a rebase, it is not
checked, and the run prints a line that says so.

Ending `odin run` does not end its session: the next run follows it again, or shows the
question it left, before anything new starts. Inside a session that `odin run` started
(`ODIN_RUN=1`), never start it again: do your step, and ask as that session was told.

`odin map plan [<effort>] [--text]` shows, read only, what can run in parallel on one
effort map: the items to start now (with `run.max_features` and `free_slots`), the waves, the widest
wave, the longest chain, the item most others wait on, implied dependencies and reasons
marked `unsure:` (exit 0 `acceptable` or `uncertain`, exit 2 for a broken map).

## Heavy Commands Take Turns

`odin queue [--short | --slots <n>] [--max-wait <minutes>] [--time-limit <minutes>] [--label <text>] -- <command> [args...]`
runs a command when no other `odin queue` on this computer runs one, in any repository.
With `--slots 2`, two run at once: the largest number that a running or waiting call asked
for counts for all of them, in the order they came. Inside `odin run` one run
of Vitest 4, pytest with `-n auto`, Stryker or mutmut gets most of the processor: set no
worker count, unless the tests must run one after the other.

- **Use it for** a full test suite, a mutation run or a build: several at once slow the
  computer down until tests fail only by timeout.
- **With `--short`** for a few test files or a single spec that end within 2 minutes:
  `odin queue --short -- pnpm vitest run tests/a.test.ts`. It passes the heavy runs, at work or
  waiting, and waits only for another short run and for free memory. Over 2 minutes
  (`--time-limit` can only lower that) it is ended, exit 125, no result: run it again
  without `--short`. Never for a suite, a mutation run or a build.
- **Not for** one quick test, a lint, `odin preflight` or `odin reprove-red`: run those
  without the queue.

Example: `odin queue --label "full suite" -- pnpm test`. The command is one program with
its arguments; for a shell line use `-- bash -c "<line>"`.

Each finished run is recorded with its commit and whether the work tree was clean (an
untracked file git does not ignore makes it unclean). `odin suite-proof [--commit <rev>]`
reads that record: exit 0 `proven` when a run of `suite.command` (`.odin/config.json`)
passed on exactly that commit with a clean tree, 1 `owed` (`next` names the command), 0
`unconfigured` with verdict `uncertain` when no suite is set, 2 when the record is broken.
A written `Full suite` line proves nothing; cite `odin suite-proof`. Its summary names
the command that ran; an uncommitted config can swap that command unseen, and the record
cannot stop it, so check the named command.

**Groups of tests.** Odin cannot guess which tests depend on which files; `test_groups` in
`.odin/config.json` says it: `[{"name": "import in the browser", "command": ["pnpm",
"e2e:import"], "paths": ["src/import/**", "e2e/import/**"]}]`, with `"root": "web"` when the
command runs from a folder. Then `odin suite-proof` adds a line for each group. `holds`: it
passed on the named commit and no file it depends on differs here. `owed`: such a file
changed, its last run failed, or there is none; the line names the command. `cannot tell` is
never `holds`. Dependency files, tool settings and test support that no group names count
for every group. Another line counts and names the changed production files in no group.
This informs only: it helps to choose what to run while you build and fix, and never stands
in for a run that the contract or a gate requires. The whole suite still runs once at the
end and is judged as before, since the list may have gaps.
Propose the list when a project has several slow commands: read what each one's tests open
and import, put the tests' own files in `paths` too, show the developer the exact JSON, and
write it only after a yes. When a file turns up in no group, or a test broke whose group
held, propose the missing path in the same way.

`odin queue [--slots <n>] [--max-wait <minutes>] [--time-limit <minutes>] [--label <text>] --mutation <base>`
runs `mutation.command` (`.odin/config.json`) from the repository root on the source
files changed from the merge-base with `<base>` to `HEAD`, excluding tests, non-source
files, tool configs and generated files (left-out files are named on stderr). `{files}`
repeats its word once per file (`--file={files}` becomes one flag per file), `{files:,}`
joins the files with commas in one word, and with neither the command runs as written
over the whole project and notes `not scoped`. It refuses uncommitted tracked changes
(exit 125, `broken`): commit them first, since a mutation run judges `HEAD` (untracked
files are not mutated). When no mutable source file changed, the command does not run
and exits 0 with `verdict: uncertain` and `data.state: nothing-to-mutate`, which is never
a pass. `mutmut` selects mutants by name rather than by file, so it cannot be scoped
with `{files}` directly: point `mutation.command` at a project script that takes
`{files}` and names their mutants.

**How long a mutation run counts.** A run counts for each production file that has not
changed since it. After a fix in some production files only those are run again, as
`odin next` says. After a change of tests alone nothing is owed again, since added tests can
only kill more mutants: run only the survivors that the new tests are meant to kill, when
the tool can be limited to them (by file and line range, through `odin queue -- <command>`,
the one mutation run made without `--mutation`), and name both commits and both runs in the
evidence. When a test file or its support lost or changed lines since a run that counts,
`odin next` names it: the run may now be too kind, so look at that change. That owes nothing.

After a change of tests alone, run the changed test files; the whole suite runs once, on the
final candidate. This is guidance, no gate, and the merge rules
(`review-and-integration.md`) stay as they are.

**Slow checks** run once, after the reviews. A slow check takes minutes, and the contract or
a required gate asks for it: a whole suite, a browser suite, a proof with real data. It runs
on the candidate that survived the reviews, its delta pass included, and before that
candidate is accepted (in fast, before the next slice builds on it). Until then it is
`pending`, and the evidence says so. Only its moment moves: what had to pass still has to.
Run one earlier only when a reviewer cannot judge a behavior without its result, or for a
`needs-run:` line picked at triage. One that fails is no small point: after a fix, **Slice
Loop** step 4 (`candidate-workflow.md`) asks for fresh checks and reviews within the round
cap, and then the slow checks run on the new candidate. Mutation and a merge solved by hand
keep their own rules.

Once no more fixes are due, `odin next` names in a `mutation:` diagnostic the production
files of the feature that no recorded run judged as they are now, as after a fix round, with
the command to run. It is no step and no question: run it before validation ends. A project
with no `mutation.command` and no recorded run of a mutation tool hears nothing. A run
counts for the files that its words name. When they name none, the diagnostic says that it
cannot tell what was judged: read that run's report, and do not repeat it. When a run did not
count, it says why (uncommitted changes, `HEAD` moved): settle that before the next one. A
run that ended with an error is named too: read its report, since surviving mutants and a
broken tool can end alike.

While it waits it prints who runs (label, folder, since when) to stderr, again every
minute. That is waiting, not a hang: do not stop it and do not start the command without
the queue. Prefer a background Bash call: the wait and the run together can outlast a
foreground one. `--max-wait` limits the wait only, never the run. `--time-limit <minutes>`
limits the run: a command over it is ended with all it started, exit 125, no result. In a
session of the night it is `night.command_minutes` (120) when left out: split a longer run, or
give more; `0` is none.

When its turn comes it looks at the computer for a moment, and waits while there is too
little free memory or processor (`waiting for memory: 1.2 GB free, 3 GB needed`). After 10
minutes it starts anyway, inside `odin run` with 2 test workers at most where Odin can set
them; `--max-wait` still counts. It always runs below normal priority. Never change `ODIN_QUEUE_FREE_GB` or `ODIN_QUEUE_MAX_CPU`, the limits of
the computer, to get past the wait: they are the developer's.

The exit code is the command's own. A call that was killed or timed out, and any
`odin queue: broken:` line, mean that the command did not run or did not finish: report
no result. Codes: 124 gave up after `--max-wait`, 125 the queue cannot be used or the
command was stopped, 126 the command cannot start, 127 no such command.

## The Night

`odin night on [--from <HH:MM>] [--until <HH:MM>] [--cross]` is for a developer who goes to sleep: a
question would stop the window until the morning. While the night is on, Odin's hooks deny
instead of asking, in every worktree and submodule of the repository. It starts now, or the
next time the computer's clock shows `--from` (now, when that was up to 10 minutes ago), and
ends by itself at `--until`, else at the
next 08:00, never more than 12 hours after its start. `odin night` says whether it is on,
`odin night off` ends it, and `odin status` shows a `night:` line while it is on or planned
or its list is not empty. In a submodule both also name the night of the repository around
it, which keeps the list. `odin night --help` says what the night does and does not do:
tell it to a developer who turns the night on for the first time, in their language.

Claude Code's own permission prompts still wait for the developer. A window in a folder
outside the repository, or in the folder of a bare repository, still asks.

- **An action that leaves the computer** (a push, a `gh` write, a GitHub MCP write,
  `odin map publish --apply`, `odin evidence --post`, `odin cross run`) is denied and put
  on a list. The same action from the same folder and branch stays one line for the night.
  The denial is policy, not a failure: do not retry it, change its flags or use another
  tool. Nothing of the command ran, so run its local steps on their own. Go on with local
  work on the approved branch, or end the turn.
- **A question to the developer** (`AskUserQuestion`) is denied and waits on the list with
  its options. Do not decide it, and do not ask it another way: an approval, an acceptance
  or a waiver is only ever the developer's. Go on with work that does not depend on it, or
  end the turn.
- **Any other question of the approval hook** (a commit off an approved branch, a new branch, a protected
  write, `gh pr checkout`, a command the hook cannot read) is denied with its reason and
  is not listed: name what you left out in your last message.
- **What the hook lets pass** goes on, commits on approved branches included. In a session
  of `odin run`, only the actions that leave the computer and commands the hook cannot read
  are denied, so its local commits pass. `odin cross run` passes there too when the night was turned on with `--cross`;
  without it the session goes on and records that review as `unavailable`. Never add
  `--cross` unless the developer asks for it: it sends code to another model.

**`odin run` goes on at night.** An ordinary window stops at its first question. `odin night on`
prints a line for each worktree with a feature: goes on (how much there is), or does not and
why, then the exact commands to start, as many as may run at once (`--get data.outlook`; a
command of two lines first goes to the folder it must be given from). A feature that goes on
has the time its work is likely to run out (`runs_out`), and a line says from when on nothing
will be moving, when that is before the night ends. Both are estimates: the middle working
time of the slices that `odin run` finished in this repository, for each slice and trial left.
With fewer than 3 it gives none. A question that comes up in the night is not foreseen. "Before
you sleep" lists what the developer can answer now and what that unblocks
(`--get data.before_sleep`). Tell the developer those
lines, and settle with them what waits while they are still there. Start each run
before the developer goes, or leave it running.
Each session it starts is told the rules of the night, which stand in place of every line
of a skill that says to ask the developer:

- **A finding, a failed check, a review cap:** the session takes its own recommended fix.
  The reviewers read the fix, and all of the lane's must report no blocker on the new
  packet. Two tries, then one with another mechanism from `odin:mechanism-scout`, then the
  work is put aside.
- **Procedure:** the recommended option.
- **A product choice:** only one that can be undone inside its slice, with the cost named.
  Else the question stays open for the morning.
- **Never:** an approval, an acceptance, a change of an approved contract, a weaker check.
  `odin approve record` and `odin accept` take there only a yes that `odin run --answer-to`
  kept for that very file (and commit), never the answer to another question.
- **Past a no:** after "Request changes" the night makes the change that the developer named,
  once, unless a file of the slice changed since without it, and stops there; a commit beside
  those files does not count, and the question names it. What they put off ("Not
  now"), or stopped themselves, is not started: a session that a kill ended, or a run that was
  cut off, counts as stopped by them when that cannot be told. One that went down with the
  computer goes on once `odin run` is started again.

Every such choice is recorded with `odin night took --slice <id> --kind <product|finding|procedure>
--what <text> --took <text> --instead <text>... --why <text> --undo <text> --rests-above <yes|no>`.
The last says whether a slice built on this one would have to be done again if the choice were
turned round (stored data, a name or rule other slices use, a promise across screens); left
out, a choice of any kind counts as `yes`. It is told in
`decision_notes` and in the question about its slice, with how many commits
rest on it; `odin night choices` lists them all. What the readers of a contract
named as open, small ones too, stands there in their own lines, unless a recorded choice is
clearly about the same.

A question that such a session asks all the same gets those rules from `odin run`, not an
answer. One that it puts aside, or asks again, stays open, and that feature stops. The run
itself starts a missing review, gives a failed proof, a failed validation, a red suite after a
merge and a deep review that used up its fix round to a session, and lets one state of a slice
have 3 sessions at most. A session that broke off is resumed: up to 3 times in a row, 10
minutes apart, and as long as the night lasts when the connection or the server was the
reason, 10 to 30 minutes apart. What a session left running after its turn is ended with all it
started, once it gave no sign for 30 minutes (no output, no processor time, no program that
starts or ends) or ran on for 3 hours, and the session is told so, twice at most. An `odin
queue` is never ended so, waiting or at work: its own limit counts. From
`night.stop_at_week_percent` of Claude's week on nothing new starts, in no feature. When a feature can go no further, the same call goes on with each other
feature that `odin run` was at before, once; it starts none that the developer did not, and
none whose worktree has a Claude window open.

- **A slice that is proven, with clear reviews,** waits for the developer, and the next one
  is built on it. `odin next --suppose-accepted` (and `--suppose-trial <slice>` for a proven
  trial) is the question behind that: read only, no record. When the intent plans no other slice, the deep review of the feature runs.
- **A trial:** when only the contract of the next slice waits for its approval, and every
  reviewer read that very text, from an intent packet given as a file, without a blocker, it
  is built on the branch `trial/<feature>-<slice>`, as an ordinary slice file that stays
  unapproved. The first slice of an approved intent may be one too. The next slice is built on a
  proven trial, up to `night.max_trials` (3) in a row, only when each reader wrote
  `open-choices=0` for the contract below it and the night took no choice there that slices
  above rest on: the stricter of the two counts. Work on
  another slice checks out that slice's branch. None is built where git tracks `.odin/`.

**In the morning** start `odin run` as ever and ask what it asks. First comes each product
choice (`data.state` `night-choice`): `1. Keep it`, or `2. Turn it round`, which gives the
change to a session and then asks whether what changed is right (`1. Yes, it is right`,
`2. Not yet`). `odin accept`, `odin approve record` and the pull request wait for all of them. Then
the slice that waits, then the contract of a trial. Approved unchanged, a trial keeps its
proofs, and `odin run` moves the feature's branch to it; a changed behaviour owes them
again. One built on a slice that changed since is put on the new commits first, and owes them
all; the branch as it was stays as `trial/<feature>-<slice>.before` until that slice is
accepted. Of trials that stand on each other the lowest comes first, its contract, then its
result. `3. Drop the trial` deletes its branch and those of the trials on it, and gives the
slices back to the feature's: never do that by hand. A branch with a commit that no session
is known to have made (git told none of them so, as after `git commit --quiet`) stays, as
`trial/<feature>-<slice>.kept`; the question names those commits first. A branch
of old work that nothing uses is named in the slice's next question, with the command that
deletes it: that one is the developer's to run. Then revise, or defer, its slice with `/odin:revise`.

`odin night list` prints the postponed actions, numbered, with the branch that was checked
out, and a note when it has moved since or no longer holds the commit. When the command
may be about another branch, pushes other branches too or acts in several folders, the note
says that instead. It
runs nothing: in the morning do each one the normal way, with its question. The questions
come after the actions. To ask one again, take its `questions` from
`odin night list --get data.items` as the input of `AskUserQuestion`, then clear its line; a
note says when a long text was cut or a preview left out.
`--clear <n>` or `--clear all` takes lines off the list; a number is never used again. A
state file or a line that cannot be read is named (exit 1), and such a state file counts
as off. Every call prints plain text; `--get data` prints the data.

With `"night": {"offer_from": "23:00"}` in `.odin/config.json`, a hook asks you to offer the
night with the developer's first message after that time, until the next 08:00 and past
midnight too. Ask only when you are sure that the developer typed that message just now, and
then first, before you start on it, with `AskUserQuestion`, as the hook's line says. In any
doubt ask nothing and run `odin night later`: a panel with nobody there stops the window.
"Later" is the same command: the offer comes back with the first message an hour later.
"Not today" needs no command, since each evening has one offer. When the question held the
introduction, run `odin night told` once it was answered, or it comes again. Nothing is
offered while the night is on or planned, here or in the repository around a submodule.

## Removing A Worktree

Remove a linked worktree with `odin preserve --worktree <path> --remove`, never
with `git worktree remove`: untracked `.odin/` files and the records in the
worktree's git dir go with the worktree, and on Windows git can delete through a
folder link into the folder it points to. `odin preserve` copies those files to
`<git-common-dir>/odin/preserved/`, reads the copies back, and only then removes
the worktree, unlinking links without following them.

1. Run `odin preserve --worktree <path>` first. It makes the copies and removes
   nothing.
2. Run `git -C <path> status --short --branch --ignored`. Its `!!` rows are ignored
   files and folders, such as a local database; `odin preserve` copies only Odin's
   own files, so the removal deletes the rest without naming them. If the first
   line says `HEAD (no branch)`, show the developer its commits and ask which branch
   should keep them before you go on.
3. Show the developer every `data.skipped` row (`path`, `reason`) and every `!!`
   row outside `.odin/`. None of them is copied, and the removal deletes them all.
4. Once the developer agrees, run it again with `--remove`, from another checkout.

Exit 2 is broken: the diagnostic says why, such as uncommitted work in the
worktree, a locked worktree, or more than 200 MiB to copy (`--max-mb <n>` raises
that). Report it and stop; never fall back to `git worktree remove` or a forced
delete. A removal that stopped part way is finished by the same call.

## Worked-Out Arguments, --get And NEXT

`odin preflight`, `odin packet`, `odin reprove-red` and `odin accept` work out
the arguments you leave out from the branch and the feature's slices, finding the
feature as `odin status --resolve` does. `preflight` works out the slice file,
base and candidate; `packet` the slice file, and in candidate mode also the base,
candidate and patch; `reprove-red` its `--commit` and `--base`; `accept` the
slice file and `--commit`. The slice is the unfinished one whose `build_branch`
is this branch, the candidate is that branch's head, and the base is the earlier
slice's accepted commit (for the first slice, the merge-base with `origin/HEAD`
and `main`; when they differ and one holds the other, the newer one, or the older
one when the newer is the candidate itself, and the output says so; with neither
ref and no remote-tracking branch, the merge-base with `master`, or with the only
branch there is). When the branch also holds another feature, a first slice starts
at the newest commit there that a slice of that feature was accepted at, as in
`odin next`, unless work of its own is in that commit already; a base that only a
preflight ran on never moves it. A worked-out
patch is a `git diff` under
`<git-common-dir>/odin/patches/`, which `odin clean` sweeps. A bare `odin accept`
takes the branch head, and asks for its proofs like any accept. The first diagnostic, a `context:` line, says what was chosen and from
where. An argument you give always wins. When there is no candidate or more than
one, an earlier slice has no accepted commit (one that only a review fix voids has), the slice has no `build_branch`,
nothing says which branch is the target, or `origin/HEAD` and `main` give
merge-bases of which neither holds the other, the call stops as broken
(exit 2) with the candidates and the flag to pass. Pass that flag; never guess.

Every command takes `--get <dotted.field>` and prints only that value, such as
`--get data.slice_file` or `--get next` (a number picks an array item): a string
raw, anything else as JSON. The exit code stays the command's. A field the output does
not have is broken (exit 2), and a broken envelope is printed whole. `--get` is
read only before `--`, so a wrapped runner keeps its own arguments.

`preflight`, `reprove-red`, `accept`, `packet`, `doctor` and plain `status` name
their most likely next step in `next` and end with a `NEXT:` line: a command, or
`NEXT: none (<why>)` when a person decides or the work is not a command (fixing
findings). The command carries only the arguments you gave; the next call works
the rest out again. `NEXT:` is a pointer, never proof: the gates still decide.
