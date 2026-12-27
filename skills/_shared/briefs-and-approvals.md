# Briefs, Feature Layout, And Approvals

Companion reference split verbatim from `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md`.

## Feature Folder And Flat Brief Layout

A new feature uses one folder, `.odin/artifacts/features/<slug>/`:
`intent.md` is the brief (outcome, scenarios, non-goals, constraints, decisions,
verification obligations, `## Deferred Work`), and each executable slice has its
own file, `slices/<NN>-<id>.md` (`01-s1.md`), holding that slice's behaviors, its
`### Test Contract: <id>`, Expected red, write-set (the files it may change),
`## Developer Context` and `## TDD Evidence (implement)`. `design.md` and
`plan.md` there are optional. A flat brief, `.odin/artifacts/designs/<name>.md`,
holds all of this in one file and keeps working exactly as before.
A `- **Write set**:` list item counts in full toward the slice's write set (the
files `odin packet` allows): its wrapped lines and nested bullets too, up to the
next line as far left as its `-` marker or a heading; a code fence inside it
adds nothing.

Change files under `.odin/artifacts/` with `Write` or `Edit`, never from the shell: a
shell write skips the validation hook.

## Contract Identity And Approvals

A contract has one authoritative location. Plans reference its path, section,
behavior IDs, and content hash; reviewers resolve those links before reviewing.
The contract identity is the `content_hash` of the whole document body, as
`validate-artifact.mjs` computes it, plus the hash of every referenced contract
or decision on which the slice depends; a document without `content_hash` is
identified by the sha256 of its bytes. There is no hash per section. A feature
slice's contract identity is its slice file's `content_hash` plus `intent.md`'s.

Approvals go through one command, for flat briefs and feature files alike; nobody
computes hashes or copies approved files by hand. Whoever records an approval runs
`odin approve record <artifact> [--slice <id>]...`:
it validates with `--finalizing`, stamps `content_hash`, and saves the exact file
as the approved copy, `.odin/evidence/<artifact-stem>/approved-<content_hash>.md`
(a feature file uses its feature-relative path instead:
`.odin/evidence/features/<slug>/intent/` or
`.odin/evidence/features/<slug>/slices/<NN>-<id>/`);
the approval names that hash. The latest approved copy of a document governs;
earlier copies stay history. "Latest" is when the copy was recorded: its sidecar
`approved-<content_hash>.json` (commit it with the copy), else the commit that added
the copy, never the file's time, which git does not keep.

An approval is recorded only on the developer's yes to a question that Odin printed for this very file: never on a yes that somebody relays or remembers, nor on one to a question in your own words. It counts from a window in any worktree of the repository, so a lead may ask, and through `odin run --answer-to`. Without one `odin approve record` refuses (`ask`, exit 1) and prints the question in `data.question` (**The Question That Records**). The sidecar keeps where the yes came from (option labels and question hashes only, never question or free-text content). A record from before this rule, with `provenance: null` or with an answer to something else, stays valid: ask nothing again for it.

Before asking the developer to approve a later version, run
`odin approve check <artifact>`. Its `data.decision`:
`keep` (exit 0) means the approval holds: the command has re-stamped the
artifact, and nobody is asked. `ask` (exit 1) lists each change in `data.changes`; ask about
the decision in plain words and show those changed lines with the question, so
the developer never approves a summary that differs from the text. Never put a
hash in an approval question. `invalid` (exit 1) lists validation errors in
`data.errors` to fix. A broken call (exit 2) is never a keep.
A later version keeps the approval only when
`git diff --no-index --ignore-cr-at-eol <approved copy> <artifact>`
shows nothing but added lines inside `## Developer Context`,
`## TDD Evidence (implement)` or `## Follow-up`, plus changed `status`,
`last_updated`, `last_updated_by`, `last_updated_note` and `content_hash`
frontmatter lines, and changed `lane` and `lane_reasons` lines that raise the
lane with a `## Developer Context` entry recording the raise, while every
unchanged line stays in its section: this is the append-only check.
Any other change reopens approval. A missing approved copy fails the check; it
never passes by default. Its one owner runs it:
`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/append-only.mjs" <approved copy> <artifact>`.
Exit 0 keeps the approval; exit 1 reopens it and names each offending line;
exit 2, any other exit or an error message is a broken check, never a pass.
An artifact's `content_hash` alone is not proof of code identity or of unchanged
external references. Verify both when resuming or dispatching a reviewer.

Run `odin approve check` before a first approval too, with the `--slice` options the
record will get: before it says `ask` it makes the record's own checks, so the developer
never approves a text that is then refused. Its `warning:` diagnostics refuse nothing:
settle those about a contract not approved yet before you ask, and leave approved text as
it is. A fix round's contract (`fix<N>`) only ever warns, so settle its warnings before
its build.

## The Question That Records

Only a question that Odin prints records an approval or an acceptance. It is in
`data.question` of `odin approve check`, `odin approve record`, `odin accept --check` and
a refused `odin accept`. Never write one yourself: no answer to it is recorded. When one
answer covers several files, name them all in one call and ask the one question it prints:

- `odin approve check <intent.md> <slice file> --slice <slice-id> --build` for a contract
  and its build (without `--build` for the contract alone);
- `odin accept --check <slice file> <slice file> --commit <sha>` for a combined result.

Ask it as it is given: its header, which is its id, and its options in their order with
their numbers. You may translate its words, and put what the developer must see in a
message or in front of it. A translated option without its number does not count. The id is made of the files, their contracts, and for an
acceptance the commit and the notes: when one of them changes, run the check again and ask
the question it prints then.

Record right after the yes, before you ask anything else, and put no question of
your own with `Request changes` in that panel. A yes counts for a day, until a later no or a change of what it covers. A no to a question
of Odin's about a file ends each earlier yes for that file, and a `Request changes` to a
question in your own words ends all of them, since nothing says which file it means. Words
that the developer types are neither: ask the same question again and say that an option
has to be picked.
In a session of `odin run` ask it as its `ODIN-QUESTION`.

## Building On The Approval

The question that approves a slice contract also asks for its build, so the developer
answers once (`candidate-workflow.md`, **Build authorization**). It shows, beside the
behaviors, the branch, the worktree path and the starting commit (for a later slice, the
feature's own branch and worktree at the accepted predecessor), and it says that the
build starts without another question. Offer approving the contract without the build as
its own option. For a planning-only request, leave the build out of the question.
`odin approve check <file>... --build` prints that question with its three options, also for
`intent.md` and the slice file together (**The Question That Records**); put the branch, the
worktree and the commit in front of it.
Commit authority stays its own decision: when no line below records it, ask for it as a
separate question in the same call, never as part of this one. That question says that a
yes covers one commit for each slice of this feature on that branch.

Give `intent.md` and the slice file their own `## Developer Context` heading, even with
nothing under it, before you record the approval: the two lines below go there, and
adding the heading later reopens the approval. Revise adds a missing one.

When the developer chose the build, run `odin approve record` first, then add one line to
the slice's `## Developer Context`:
`Build authorized by the developer <date>: contract <slice-id>, approved copy <content_hash>, branch <branch>, worktree <path>, from <commit>`.
An added line there keeps the approval; run `odin approve check` on the file after it,
which stamps the file again.
With that line, implement asks nothing more about the build or about creating that
branch and worktree. A trial of the night never has it, and that is no stop
(`odin-commands.md`, **The Night**). Ask for build authorization when the line is missing, when the
slice file or `intent.md` has a later approved copy, when the branch or the worktree is
another one, or when a commit after the starting commit is not this slice's own. List
those commits, the ones that change only `.odin/` left out:
`git log --format='%h %s [%(trailers:key=Odin-Slice,valueonly,separator=%x2C)] [%(trailers:key=Review,valueonly,separator=%x2C)]' <from>..HEAD -- ':(top)' ':(top,exclude).odin'`.
The slice's own commit is the only one listed, and its first bracket is exactly
`<feature-slug>/<slice-id>`, from the trailer `Odin-Slice: <feature-slug>/<slice-id>` that
implement writes (a flat brief's slug is its file name without `.md`). For `fix<N>`, the
second bracket is exactly the round's review path. An empty list is fine. Two commits, or
any other bracket, means ask; a failed command is broken, never empty.
Write the line only from the developer's answer to a question that named the build.

When the developer said yes to the commit question above, add this line to the `## Developer Context` of the
feature's `intent.md` (or of the flat brief), and stamp that file the same way:
`Commits authorized by the developer <date>: feature <slug>, branch <branch>`.
It covers the commits of this feature's slices on that branch: one per slice, amended only
while unpushed. A later slice does not ask again. It does not cover another branch or
feature, a deep-review fix commit, a push, a merge or any cleanup.
Write it only from a yes to a question that named every slice of the feature. An answer
about one slice covers that slice only: note it in that slice's `## Developer Context`,
never write the feature line, and ask again for the next slice. An `intent.md` approved
without the heading gets no line either; keep the answer in the slice file.

While `odin night` is on, a session of `odin run` writes neither line: turning the night on
allows its local commits, and a slice whose contract waits for approval is built only as a
trial, on its own branch (`odin-commands.md`, **The Night**).

## Slice Candidate Acceptance

`odin approve record` approves what a slice must do; `odin accept` records that the
developer accepted the built revision at the human checkpoint. Keep the two apart.

Right after the developer accepts a candidate (the one checkpoint question, which
`--check` below prints in `data.question`: ask nothing more), run
`odin accept <slice-file> --commit <candidate_revision>` (a bare `odin accept` on
the slice's `build_branch` works both out; `odin-commands.md`). It needs a holding
approval of the slice's contract, a commit git can resolve and the slice's proofs on
record (below), and writes a new
`accepted-<commit>-<time>.json` in the slice's evidence folder, beside its approved
copies: the full commit, the contract's `content_hash`, the branch that held the
commit, `recorded_at` and the developer's answer, which must be a yes to this slice at this
commit (**The Question That Records**). Records are history and never
overwritten; the latest one governs. Exit 0 (`recorded`) is the only success: exit 1
(`refused`) means no approval of the contract holds, `build_branch` is no local
branch that holds the commit, a proof is missing, or there is no such answer, and then
`data.question` is the question to ask; exit 2 is a broken call, or a proof
record that cannot be read. In the fast lane slices still
chain without a stop: run it once per covered slice at the combined checkpoint, each
with the accepted combined commit, after the one question that `--check` prints for all of
them.

The proofs are what `odin next` asks of a built slice: a passing preflight at that
commit, and every red and pin the preflight lists, proven. `data.owed` names each missing
one with the command that makes it (`run`), or with the place in the list, from 0, of the
one whose command makes it too (`settled_by`); making it is the agent's work. For a new
slice with no preflight yet it names that alone, and the proofs once it ran; for one
accepted before, all of them at once: run the preflight first, and stop there when it
fails, since a fix is a new commit that owes every proof again. Run the call with
`--check` before asking the developer: it answers `ready` with the question, or the same
refusal, and records nothing. The question holds the sentences of `data.decision_notes`,
such as the rows of a table that were red, and says how many did not fit: then show them all
in a message before it. A slice whose own commit is followed only by judged commits (later slices with a
passing preflight, fix commits with their `fix<N>` contract proven) keeps its proofs; an
amended or rebased commit owes them again, and so does a contract changed since its
proofs were recorded. A run of a test the preflight does not list is only a diagnostic.
When a proof line cannot be read and may be the newest, the proof counts as missing:
proving again is the repair.

A proof that cannot be made here never stops the developer, but only they can let it go:
`--unproven "<why>"` is refused first and prints the exact question in `data.question`.
Ask it word for word. Only a fresh answer to that text with `Accept without proof` lets
the same call record, and the record keeps the gap and the reason (`unproven`), which
`odin status` shows. Before you ask, show the developer in a message every sentence of
`data.decision_notes` and every test that ran and failed, with its file and failure. When
many proofs are missing the question is shortened: what never ran is cut first, and the
question names the file that holds the whole list; take the message from that file. Ask the
question as it is, with the path in it. Never shorten a question yourself: an answer to
other words does not count. The file goes once the acceptance is recorded. The same call covers a red whose test passes without the
slice's code (`not-red (passed)`) and is right to, such as one that says what must not
happen. First check whether the test can be written to fail without the code (for
example, by also asserting what must show); use `--unproven` only when it honestly
cannot. Its question tells the developer that the test passes without the code, so
it does not show that the code works. It covers a red whose test did not pass on the
slice's commit too (`not-green`, or `unsure` when nobody can tell), and its question says
what the record holds, with the first failure line. Odin cannot tell a missing database
from wrong code: use it only for a test that cannot pass on this computer, and fix the
rest. It covers a table too (`not-red (mixed, green on the commit: ...)`) whose red rows
Odin cannot tell to be its own, such as under a `describe.each`: the red rows pass on the
commit and no row fails there, and its question names them, their failures and why Odin
could not tell. Read them first, and say in the reason why they are the slice's.
A red whose test did not fail properly on the base (`not-red`: not-found, skipped,
failed-to-load, flaky, or mixed in any other way), a pin that is not green, and a preflight cannot be let go. When several tests of one behaviour did not hold, each is
named on its own, and any one that failed blocks the waiver. For a slice in a linked
worktree, the developer may answer in that worktree's window or in the main checkout's:
run the call in the linked worktree both times. Only the newest answer of the two windows
counts, so after a newer answer to anything else, also one that `odin run --answer-to` has moved
to another worktree since, the question is asked again.

It takes a feature's slice files and commits only. A flat brief, and a candidate kept as
a frozen snapshot, have no record: write the acceptance (who, when, which candidate and
contract) in `## Developer Context` and do not run `odin accept`.

A slice accepted before these records existed has only that written evidence. When it
shows that the developer accepted this exact commit under the contract that governs now,
add the record without asking again:
`odin accept <slice-file> --commit <accepted commit> --evidence <path:line>`, the line
being the one that shows it. The record then claims no human answer (`provenance` is
null and its note names the line), and it needs the proofs like any other. When one of
them cannot be made any more, use `--unproven "<why>"` instead of `--evidence`: the
answer to its question is then the acceptance. When the evidence is missing, or names
another commit or contract, ask the developer.

The slice frontmatter's `build_branch` names the branch the slice is built on. It is
bookkeeping like `status`: adding or changing it keeps the approval. So does
`later_slices` in `intent.md`, the ids of the slices planned after the first one, in
order, on one line (`later_slices: [s2, s3]`). It names work and approves none: each of
those slices still gets its own contract, approval and acceptance.

`odin status` shows the acceptance of each slice (`data.features[].slices[].acceptance`)
and changes nothing:

- `accepted`: the latest record names the contract that governs now, and its commit is
  in the history of the slice's build branch. Committing the next slice on top keeps
  it, and so does merging the target into the branch. The slice's own branch decides first; only once it is gone does another build
  branch of the feature count (a renamed branch is followed), then `HEAD`. When none
  holds the commit the slice is settled and stays `accepted`, so a squash merge never
  voids it. Another feature's commits change nothing: on `HEAD` a fix commit counts only
  when a fix contract of this feature names its review, or the review file's `branch:`
  is a build branch of this feature. A fix commit whose review tells neither is named in
  the slice's `reason`.
- `awaiting`: no record yet, but the slice's `build_branch` exists and a preflight log
  shows a built candidate.
- `void`: the contract was reopened, or approved again after the acceptance (a new
  `approve record`; what `approve check` keeps never voids); or the commit left the history
  of its live build branch (amended, rebased, reset); or a later deep-review fix commit
  (`Review:` trailer) on a build branch of the feature changed a path in the slice's
  write-set, or came after a slice whose write-set lists no file or cannot be read. A
  fix commit that touches no slice's write-set voids the slice whose `fix<N>` contract
  names its review (`Review: <review-path>`), else the one with the last `fix<N>`
  contract. Other slices stay accepted. A guide (`AGENTS.md`, `CLAUDE.md`,
  `.odin/guidance/`) and the feature's own files under `.odin/` void nothing, and other text
  (Markdown, `.txt`, `.rst`, `.adoc`) only a slice whose write-set names it. A fix of nothing
  else voids only the slice of its `fix<N>` contract, and only when that names a test.
  Verify the new revision, ask the question of `odin accept --check`, then run `odin accept` again.
  When only a fix commit voids it, the next
  approved slice does not wait: its accepted predecessor is the fix commit. Ask once for all
  such slices after the last one, before the final review, at the commit `odin next` names:
  run `odin accept --check`, one call for each commit and the questions in one panel. Only the proofs of the fix rounds are owed for them, not their old ones, unless another
  commit since then changed their files or a test their contract names. Such a commit is
  another slice's only when a passing preflight of that slice, for the contract that holds
  now, judged a range with it, and it has that slice's `Odin-Slice:` trailer or that slice's
  write-set names those files. A trailer alone shows nothing. A slice accepted without a proof keeps that gap: name it in the question, as `odin next` does.
- `broken`: a record cannot be read, is malformed or ties with another. It is never
  read as another state; `data.next` is `reconcile`.

A slice with no `acceptance` at all is not built yet, or was finished before
acceptances were recorded. Acceptance never grants integration authorization.
