# Both halves of a red proof

A red proof says that a slice's test shows the slice's work. That takes two runs: the test
fails on the base, and it passes on the slice's commit. Odin used to judge the first only;
the second was an optional second opinion (`reprove.shadow: "two-sided"`) that was logged and
decided nothing. Both are now part of every red proof.

## Why the second opinion said `unknown`

pytest stops at the first file it cannot import, and Playwright at the first spec it cannot
load. In a call with such a file, the tests of the other files never run. Odin then proves
those files in runs of their own and takes each test's result from there. (Today only
Playwright needs it, since a pytest call names one test.) The second opinion
was taken from the first run only, where those tests were missing: `unknown`, with no reason.
The answer of their own runs was thrown away. Vitest runs every file, so it was never hit.

Now there is one run on the commit, after every run on the base, and each test is judged by
its own two results.

## What each result means

| On the base | On the commit | Verdict |
| --- | --- | --- |
| red | passed | proven |
| red | failed, file does not load, flaky, not in the report | `changes-required`, test named |
| red | skipped, no report, run broken or not finished | `uncertain`, with the reason |
| not red | not asked | `changes-required`, as before |

A table (pytest's parametrize, `it.each`, a title made in a loop) is one test with many cases.
A slice that adds a row to a table that passed is red on the base in that row only. That is
the slice's red, so the test counts as red when every case is a row of that one test, at least
one failed and the others passed. On the commit every case has to pass, and the cases that were
red have to be among them.

The other rule we looked at was to join a proof of the row alone to its test. It needs two
records to agree on the commit, the base and the contract, and the row's run says nothing of
the other rows, so a second run of the whole test would be owed anyway. One run holds it all.

An old row that fails by chance on the base can look like a red, as any flaky test can. The
red cases and their failures are named wherever the proof is read, up to the question that
accepts the slice, and `--repeat 2` asks for the same ones in both runs.

A report gives names, not tables. Two pytest classes, or two describes, with a test of the
same name are told apart by where the case stands. In a JS/TS file, a red case whose name
another test of the file could also have made does not count, and neither does any case when
ast-grep cannot read the file. A test may be registered through a name Odin does not know
(`dbTest(...)`), so such a call outside a test or hook is a doubt when its title could match.
One whose title cannot be read is a doubt when it looks like a registration: two or more
arguments, a value nothing uses, and no name from a Node module or a built-in object. In
another test's title every `%`, `$` or `${...}` stands for anything or nothing: a runner knows
more marks than Odin does.

One gap is accepted: a call in a named function, or in one kept in a variable, is not looked
at (`const all = () => dbTest(c.title, c.run)`). Test files are full of helpers that call
something else. Measured on the 668 tables in Odin's own tests: with none of these limits such
calls left more than 600 in doubt, with all of them 4.

On the commit a failed result of the same describe that the test's title may have made, but
that Odin does not read as its case (a row with an empty value), is a failing case.

In doubt the red does not count. A false proof costs trust, a doubt costs one question: when
the red cases pass on the commit and no case fails there, the developer may accept the slice,
told the red cases, their failures and why Odin could not tell. A case skipped on the base
may be skipped on the commit too, since this computer may never run it.

A run that names no test has only the runner's exit code and its report. Exit 0 says that
nothing failed, not that the slice's test ran. So it is proven only when the report shows, for
each test file the slice changed, a passed test and none skipped or failed. Without a report
that can be read it is `uncertain`. A skip in a file the slice did not change does not count.

The run on the commit is a clean copy of what git holds. A test that needs an ignored file or
a service can fail there without the code being wrong. Odin cannot tell the two apart, so it
says what it saw, and only the developer can let it go (`odin accept --unproven`). One case
it can tell: an app or a browser that never started tested nothing, on either side. That is
`cannot be proved here`, never a red and never a failure of the code.

## Proofs recorded before this

A new red line in the proof record has the field `green_half`. A line without it is older.

| Slice | Its old proof |
| --- | --- |
| accepted | Nothing changes. Nothing is asked again. |
| being built, proven at its commit | Still counts, also when the second opinion had said `broken` or `unknown`. `odin proof show` says `green owed` or `green unsure`. |
| being built, and a proof of the test runs again | The new line asks for both halves, and the newest line decides. |
| being built, with a new commit or a changed contract | The proof is owed again as before, now with both halves. |

A table recorded as `mixed` before Odin read its cases is owed again, and the same call may
prove it now.

An older Odin still reads the new lines. It sees the red and not the second half. A table
proven by its red cases is still `not-red (mixed)` to it.

## Several tests in one call

A call makes two runs, base and commit. Vitest, Jest and Playwright get the test file, not
the test, so ten tests of one file in ten calls ran that file twenty times and read one
result out of each run. `odin preflight` and `odin next` now name all of them in one call
(`skills/_shared/reprove-groups.mjs`). The run is the very same one, so nothing is less
strict: what a test may owe to its neighbours, the time limit and what breaks the run are
what they were. A broken group has no fallback to single calls, since each of them would
make that run again; no test of it counts as red or passed.

Measured with ten tests of one file in a small repository: 10 calls, 20 runs and 65 s
before, 1 call, 2 runs and 8 s after.

Tests of two files are not joined. They would run beside each other in one copy, and one
file that breaks the run would take the other with it.

pytest tests are not joined at all. pytest gets one test and runs it alone, so today a
test proves itself. In a joined run, test B can pass on the commit only by what test A left
in memory or on disk. We looked at three ways to keep it as strict:

- **A second run in reverse order.** It is not enough with three tests. When A and C both
  leave what B needs, B passes in both orders and fails alone. Tried with the real pytest:
  both orders said `acceptable` for B, and B alone was `changes-required`. The base side has
  the same gap, where A and C may both break B.
- **A process for each test in one copy.** Memory is clean, but files left in the copy are
  not, and pytest still starts twenty times for ten tests. It saves the copies only. Putting
  the copy back between tests does not change that: `git clean` and `git reset` trust file
  times and the copy's own `.git`, which a test can change, and a check that reads every file
  again costs much of what a new copy costs.
- **A process and a clean copy for each test.** That is a call for each test, as today.

So no safe form makes fewer pytest runs. Measured in a Python repository of 1,257 files, the
two pytest runs were 43% of a call and the two copies 35%. Sharing all but the pytest runs
would have saved less than half, even if putting the copy back cost nothing. The copy is
made faster instead: git writes its files with 4 processes, about half a second for each
copy instead of one. Ten calls took 93 s instead of 105 s on a busy computer.

A call written by hand that names several pytest tests is refused: exit 2, nothing runs,
nothing is recorded, and the call for each test is printed. It used to run them together, in
the order given. Tried with the real pytest: test B, which passes only after test A, was
`acceptable` beside it and `changes-required` alone. Two cases of one table named on their own
(`test_x[1]`, `test_x[2]`) are refused too. The second can lean on the first in the same way,
Odin prints one call for each of them as well, and a call that names `test_x` once runs the
whole table. Proofs recorded from such calls before this stay as they are.

## Cost

One more run of the same tests, after the ones on the base and never beside them; two more
with `--repeat 2`. The call's
revisions, copy plan and links are worked out once. The follow-up runs on the base need no
second run of their own. The copy is made fresh, because a test may leave files behind.
Nothing runs on the commit when no test was red.

A recorded full-suite run is not used instead: `odin suite-proof` keeps the exit code of the
suite, not the tests it ran, so it cannot show that this test was among them.
