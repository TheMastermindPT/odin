# Independent Artifact Review

Before dispatch or triage, read `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` and `${CLAUDE_PLUGIN_ROOT}/skills/_shared/review-and-integration.md`. Together they own the common packet, frozen identities, referenced contracts, evidence validity, and readiness/acceptance rules. This file owns only dispatch of the independent code/coverage pair, their merged table, and user triage. The pair runs for slice candidate reviews where the slice's lane requires it (the shared **Lanes** table); intent reviews in design and plan follow the same table (normal only). Preserve the public agent names and role boundaries.

The caller supplies **write-step** (the existing artifact write), **review-step** (the review heading), and **triage-step** (where the user decides findings). Reuse the write-step's resolved artifact path; do not rebuild it from the current directory. Substitute these references below rather than assuming fixed step numbers.

## 1. Check and dispatch one frozen packet

Require an explicit `mode=intent` or `mode=candidate`. Read the shared contract and validate the caller's common inputs: `mode`, `workflow_path`, `artifact_path`, `slice_id`, `repository_path`, `base_commit`, `candidate_revision`, `patch_path` (candidate mode), `requirements`, and `evidence_paths`, plus its required identity/contract references. Write `patch_path` once, outside the frozen candidate, from the same identity every reviewer inspects. Earlier review reports are not evidence for a new review: leave them out of the packet. The one exception is the code reviewer's fix packet in round 2 or later of a stage (**Round 2 and later**, below). Resolve `workflow_path` to the readable absolute path of `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md` in the installed plugin before dispatch. `slice_id` may be omitted for the pair's whole-current-brief review; it is required by slice-verifier. Verify the artifact and required inputs are readable before dispatch. Missing inputs mean incomplete review, not an inferred mode or empty candidate.

- **Intent:** no actual candidate is required. Review feasible intent, scope, contracts, test seams, and the situations the code at those seams can reach that no behavior covers, before build. A clean intent review cannot claim tested/runtime readiness or implementation correctness.
- **Candidate:** the parent has already frozen the actual worktree and evidence under the shared contract. Review the actual diff/files/tests against the exact accepted predecessor/base `base_commit`, not the original integration target base. Inspect the supplied immutable `candidate_revision`; never reconstruct HEAD plus artifact code fences.

The parent owns snapshot derivation and evidence collection. Validate its commit-or-frozen-patch identity and accepted-predecessor evidence using the shared contract, without creating a second snapshot format here. Ensure contract references bind the exact `content_hash` of each referenced document. Reviewers read the referenced normative behavior sections, not merely headings or local summaries. Each reviewer must inspect the same frozen target and evidence. No per-reviewer revisions, modified packets, or substitute branch tips.

Serialize the validated shared packet once as `review_packet`, a string containing the common inputs and their existing bindings. For a feature slice, that string is the `odin packet` output the shared **Candidate Identity** names (its `data.rendered`, verbatim, which carries the bindings under the same names), built only after the deterministic checks and the preflight; a broken packet (exit 2) blocks dispatch, and its `packet_bytes` and `packet_sha256` are recorded with the review evidence. Both roles receive that identical string (for a large packet, the identical file, below); their registered agent instructions supply the different review lenses. When slice-verifier is also mandatory, give it the same frozen packet, including `slice_id`, independently of the pair's outputs. Reviewers receive no other reviewer's conclusions. Reviewers may read Git themselves through a read-only allowlist (git diff, show, log, blame, grep, rev-parse, merge-base, ls-files, ls-tree and cat-file, plus `rg`, `wc`, `head`, `tail` and `cd`; `${CLAUDE_PLUGIN_ROOT}/hooks/_shared.mjs` BASH_ALLOWLIST denies everything else and approves exactly that), so they can read a base file with `git show <base>:<path>` instead of reconstructing it; the parent still supplies `patch_path`, the frozen view every reviewer shares. Do not broaden shell/write permissions beyond that allowlist, or ask a reviewer to generate snapshots or run tests.

**A large packet.** A packet over 16384 bytes may go to the reviewers as a file; a smaller packet stays inline. Write it once, outside the frozen candidate, in the slice's evidence folder: for a feature slice, `odin packet ... --out <path>`; for a flat brief, which that command refuses, write the serialized `review_packet` to the file yourself and record the bytes and SHA-256 the command below prints. Use a new file name each round (`review-packet-<mode>-<round>.md`), so a later round never overwrites an earlier packet. Then send only these lines as the prompt, the same for every reviewer of the round: `mode`, `packet_path` (absolute, with `/`), `packet_bytes`, `packet_sha256`, and "read the packet file in your reading order, its Developer Context section last, to its last line". Their Bash allowlist means reviewers cannot compute a SHA-256, so you check it: right before dispatch and again after the last reviewer returns, run `node -e "const b=require('fs').readFileSync(process.argv[1]);console.log(b.length,require('crypto').createHash('sha256').update(b).digest('hex'),b.filter(x=>x===10).length,b.toString().trimEnd().split('\n').pop())" "<packet_path>"`, which prints the bytes, the SHA-256, the line count and the last non-empty line, and compare the first two with the recorded ones. If the file is missing, unreadable or different at either check, every review of that round is `broken`, never clean.

**Proof of a full read.** Each reviewer of a packet file reports its line count, quotes its last non-empty line and echoes `packet_sha256`. Compare all three with what your check printed: a missing or wrong value makes that review `broken`, never clean. Never put the line count or that line in the prompt.

**Round 2 and later.** Round 1 of every stage (intent and candidate) sends the full packet to every reviewer. In intent mode, also save each round's packet as `review-packet-intent-<round>.md`, even one sent inline, so the next round can pass it as `--prior-packet`. From round 2 of the same stage, write this round's full packet to a file (as for a large packet) and run `odin fix-packet --mode <mode> --full <that file> --findings <the prior round's review file> --out <folder>/review-packet-fix-<mode>-<round>.md`, adding `--prior <prior candidate> --candidate <candidate>` in candidate mode or `--prior-packet <the prior round's packet file>` in intent mode. When its `data.packet` is `fix`, artifact-code-reviewer gets that file instead of the full packet, with the same prompt lines and full-read checks as a large packet. artifact-coverage-reviewer, and slice-verifier when it runs, still get the full packet. When `data.packet` is `full`, or the call is broken (exit 2), every reviewer gets the full packet. Save its envelope as `fix-packet-<mode>-<round>.json` in the same folder: its `full_bytes`, `fix_bytes` and `ratio` show whether fix packets stay under 60% of full ones.

Send the two Agent calls together to run in parallel:

```javascript
Agent({
  subagent_type: "odin:artifact-code-reviewer",
  description: "independent code and test-contract review",
  prompt: review_packet
})

Agent({
  subagent_type: "odin:artifact-coverage-reviewer",
  description: "independent verification-coverage review",
  prompt: review_packet
})
```

**Optional cross-model review (opt-in, human-approved).** A slice review runs it only when the developer explicitly asks for a second model for that review. `review.cross` in `.odin/config.json` does not turn it on here: it runs the cross-model review once per feature, at deep-review. Ask the developer before sending the packet externally. Build the portable packet with `odin packet --mode <intent|candidate> --for-cross ... --out <packet.md>` (repo-relative paths only, same frozen identity and contract hashes; `--for-cross` runs the pre-send secret, personal-path, and `ODIN_PRIVATE_TERMS` gate and exits `2` with `{ file, line, rule_id }` only and nothing written on any hit). Then choose one path: (a) **T3 Code**: fetch the answer JSON Schema with `odin cross schema --role review`, pass the gated packet and schema to a read-only `delegate_task` child on the other provider, save its JSON reply, and run `odin cross ingest --role review --file <reply.json> --rev <rev> --provider <p> --model <m>` (pass `--driver agy` instead of the default `t3` when ingesting a hand-run `agy` answer); or (b) **headless CLI**: run `odin cross run --role review --packet <packet.md> --rev <rev> [--base <base>]` (pass `--driver <name>`, such as `--driver agy`, only when the developer explicitly asked for a second model in this session while `review.cross` is off; never pass `--driver` unasked; `--base <base>` attaches `diff.patch` and is for `--role review` only; the pre-send gate checks packet, prompt, and patch before spawning and stops on `changes-required`). Save the normalised result under the slice's `evidence/reviews` folder as `cross-review-<round>.json`. Findings marked `ingest_status: "ok"` join the merged `## Plan Review` table with `source` set to lowercase `cross:<provider>/<model>` (never overriding mandatory reviewers), mapping cross severities to table tiers (`blocker` -> `blocker`, `major` -> `concern`, `minor` and `nit` -> `suggestion`) with `plan-loc: n/a`, `codebase-loc: <first evidence path:startLine>`, `dimension: cross-review`, `finding: <title>: <claim>`, and `recommendation: see claim`; findings marked `rejected-by-ingest` stay in diagnostics and never enter the table. Record `unavailable` or `broken` cross-model outcomes separately above the table without waiving mandatory reviews.

## 2. Validate outcomes and persist the table

Before merging, validate each response's mode, scope, reviewed identity/contract bindings, outcome, diagnostics, and role output against the supplied packet and shared contract. Candidate files and contract bindings must still match the frozen target after inspection. Missing outcome/identity or malformed output is broken review, not an empty findings list. A changed target invalidates the review.

The parent persists responses and their identities in the existing evidence/artifact location outside the frozen candidate; reviewers return text only. Collect all responses before writing review bookkeeping. After approval, store the review table and its triage in the evidence folder, not as a new section of the approved artifact, which the append-only check would treat as a change. If persistence would change a bound artifact, contract, or candidate input, follow the shared invalidation rule rather than silently mutating the reviewed target.

Each pair member returns `plan-loc | codebase-loc | severity | dimension | finding | recommendation`. Merge confirmed rows into `## Plan Review (<review-step>)`, adding `source` (`code` or `coverage`) and `resolution` (blank until user triage). Keep inspection outcomes/diagnostics above the table, separate from defects. Preserve actual `codebase-loc` values from both sources.

```markdown
## Plan Review (<review-step>)

Mode: {mode}. Reviewed target: {shared packet identity and contract bindings}.
Code review: {outcome and diagnostic}. Coverage review: {outcome and diagnostic}.

| source | plan-loc | codebase-loc | severity | dimension | finding | recommendation | resolution |
| --- | --- | --- | --- | --- | --- | --- | --- |
| code | {plan-loc} | {codebase-loc} | {severity} | {dimension} | {finding} | {recommendation} | |
| coverage | {plan-loc} | {codebase-loc} | {severity} | verification-coverage | {finding} | {recommendation} | |
```

Sort by severity (`blocker`, `concern`, `suggestion`), then source (`code`, `coverage`); retain each reviewer's emitted order within that bucket. One finding per row; a row that names a class keeps its listed instances. Keep the header and confirmed rows if one source cannot complete.

Below the table, keep each source's other parts under its name: `Alternatives` (advisory; shown to the user at triage, never a blocker and never a fix-round trigger), `needs-run:` lines (the parent runs the ones picked at triage, by the user or, in a **Zero-blocker round**, by the parent itself, and records the result with the row they confirm or refute), and the `polish:` line (one triage decision for the whole line).

Only when both reviewers completed successfully on the identical target and returned zero findings, add `_No findings - both reviewers completed the stated mode on the frozen review target._`. An empty table alone is never clearance. In intent mode this marker clears only intent inspection; in candidate mode it does not replace execution evidence, other mandatory reviews, or user approval. Persist diagnostics even when there are no rows.

## 3. Classify gaps without a ready fallback

Apply the shared outcome rules, retaining confirmed findings independently of inspection gaps:

- Missing required review capability: `unavailable` with the exact missing capability.
- Reviewer crash, malformed output, or timeout: `broken` with the observed diagnostic.
- Identified mandatory defects: the gate is `failed` with severity-tagged findings; do not mislabel defects as tool unavailability. Retain completed inspection and nonblocking findings separately.
- Missing evidence or an uncompleted inspection: incomplete, never clean. A mandatory incomplete, unavailable, or broken review blocks ready/acceptance even if the other reviewer is clean.

Record each source's outcome and cause under Plan Review and note the blocked gate in Developer Context. The user may triage existing findings or resolve the blockage, but there is no fallback to ready/acceptance without the mandatory review. Do not silently turn candidate mode into intent mode to bypass missing evidence.

## 4. Triage and re-review

Present `{B} blockers, {C} concerns, {S} suggestions` together with inspection status, including a blocked status when counts are zero. Before triage, run `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/fold-findings.mjs" <review file>` and show its groups: rows two reviewers raised on the same file within 10 lines, or on the same B/D id. Every row stays, and each group names every source. The developer may decide once per group; still write the decision into each row's `resolution`. A broken run (exit 2) means triage row by row. At the triage-step, record the user's decision and reason for every finding in `resolution`: start it with one of `fixed`, `dismissed`, `deferred`, `residual` or `follow-up`, then ` — <reason>`, so `node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/review-yield.mjs" --root .odin` can count how often each reviewer's findings are acted on (a cell left blank stays pending); never auto-apply or invent an apply/defer/dismiss decision. The one exception is **Zero-blocker round**, below.

Before any blocker is fixed, from any reviewer (code, coverage, slice-verifier `VIOLATION`), tag it `patch` or `mechanism`. Triage owns this question; it never waits on a reviewer's optional section. Group the blockers by root mechanism. For each group that no reviewer's `## Alternatives` already answers with a design removing its class, dispatch one `odin:mechanism-scout` (in the normal lane) whose packet is the blocker's trigger, the outcome the behavior needs, the constraints, the seam at the slice's base revision and a `do not read:` list of the files the candidate changed (`dimension-sweep-and-checkpoint.md`, **Mechanism Options**). The group is `mechanism` when a reviewer alternative or a scout option removes its class without breaking a behavior's example; otherwise `patch`. A scout that is `unavailable`, `broken` or `anchored` leaves the tag `unknown: <state>`, and that group goes to the developer as a mechanism question, never silently patched. When the scout's agent type is not found, the session started before the agent was added (agents load at session start): tag it `unknown: unavailable: restart the session to load new agents` and say so in the question. A `mechanism` (or `unknown`) group is never patched without the developer's answer to one question: patch, or switch to <the option>, with what each costs. Record the answer in `resolution` inside the existing vocabulary: `fixed — patch: <reason>` or `fixed — mechanism: switched to <option>` (`deferred`/`follow-up` keep their meaning). A `patch` group is fixed as before. Who owns a switch, and how it counts against the round cap, is in the shared **Lanes** rules.

A defer/dismiss label is not a silent scope, TDD, or approval waiver. Scope or contract changes require explicit user approval and the shared invalidation process. Findings requiring changes remain tied to their original review; do not rewrite old evidence as though it reviewed the fix.

Keep inspection completion separate from finding disposition. A completed review
can clear after explicit triage of nonblocking concerns with recorded residual risk,
but only when no mandatory blocker, required proof gap, or incomplete inspection
remains. Record that clearance separately from the original findings and outcome;
accepted concerns do not become a zero-findings review.

**Zero-blocker round.** Only a blocker starts a new review round. When a completed review, intent or candidate, returns 0 blockers (0 `blocker` rows from the reviewer pair and 0 `VIOLATION` entries from `slice-verifier`), the reviews of that stage end, but for **the delta pass** below. This rule covers slice reviews only: the findings of a clear deep-review stay the developer's to pick.

The small points are each concern, each suggestion, each `slice-verifier` `WARNING` (give it its own row, `source` `verifier`, severity `concern`), each `needs-run:` line and the `polish:` line: take your own recommended disposition for each one and go on without a question. In such a round, start every reason with `agent:` or `developer:` (`fixed — agent: <reason>`), so the table says who decided. Never write your own choice down as the developer's.

- **Ask the developer first**, whether you would fix the point or leave it, when its fix would change an approved contract, an approved behavior or a decision the developer made, or a production line in a sensitive area (**the delta pass** lists them).
- **Never yours to settle:** a blocker, a required proof gap, or an incomplete, unavailable or broken inspection. Never lower a row's severity to make it a small point. A `needs-run:` result that confirms a blocker makes its row a blocker, and this round is over.

Fix only the points chosen for a fix and dispatch no reviewer beyond **the delta pass**. A fix that changes an approved contract is never one of these: it goes through `/odin:revise`.

In intent mode, fold the points into the one question that approves the contract (for a plan, show them when you present it): show each point, who decided it and what was done. Re-record the body hash, save the change as a diff in the slice's evidence folder and show the developer its lines, naming every behavior example or Test line it changes: they approve that exact text, and the candidate review later checks the code against it.

In candidate mode, re-run the deterministic checks and preflight on the new candidate and save `git diff <reviewed candidate> <new candidate>` in the slice's evidence folder. Each reviewer keeps its result as a review of the prior candidate, and deep-review reads that diff with the rest of the feature.

**The delta pass** (candidate mode, any lane). When that diff changes a production line, dispatch one `artifact-code-reviewer` pass on the new candidate, about that diff only, before the acceptance question. Ask nobody for it. A production line is any changed line outside tests, documents and `.odin/`; when unsure, it is one. Test-only and document-only edits get no pass, unless the developer asks for one.

- **Who reads:** `artifact-code-reviewer`. Add reviewers when the developer asks, or when a production line touches a sensitive area: authentication or permissions, money, deleting or migrating stored data, concurrency, or a risk the feature's `lane_reasons` name. Then add `artifact-coverage-reviewer` if coverage rows were also fixed, and `slice-verifier` when the write-set or contract-bound files changed. A pass asked for on test-only edits runs `artifact-coverage-reviewer` in place of the code reviewer.
- **What they get:** the same new frozen packet for the new candidate only, with no prior review rows passed in, except the code reviewer's fix packet (section 1, **Round 2 and later**).
- **How often:** once per slice candidate stage. A retry of a crashed pass on the same candidate is the same pass. Once the pass has run, fix no more production lines as small points, in a later round too: record them as `residual` or `deferred`. If the developer orders such a fix, at acceptance or before, run a new pass on that fix. A pass is no fix round: it does not count toward the 2-round cap and needs no developer when that cap is spent.
- **0 blockers:** go on. Record its small points as `residual` or `deferred` (`agent:`) and show them at acceptance. Fix none of them and ask nothing about them, so the code that was read is the code that is accepted.
- **A blocker:** stop. It goes to the developer with the cap choices; never start another round yourself.
- **A failed, incomplete or unavailable pass:** say so. It never counts as done, and section 3 applies: it blocks acceptance until a retry of the same pass completes.

At acceptance (in fast, the combined one) show every point, who decided it and what was done, the outcome of the delta pass, and the size and path of the unreviewed delta, recorded as residual risk. The unreviewed delta is only what no reviewer read: `none` when the pass read the diff, else the whole diff, which then holds no production line. The developer may overturn any of them there; a production fix they order gets its new pass before you ask for acceptance again.

After changes, the parent obtains fresh evidence and reviews at the new identity, including new contract `content_hash` values where applicable. After a round with blockers, re-run every invalidated mandatory role on the same new frozen packet. Retry a broken invocation on the same identity only if the target and evidence have not changed. After 2 fix rounds (an intent review that needed fixes counts as one of them; a clean intent review spends none), with a blocker still open or its fix read by no review, stop and ask the developer as the shared **Lanes** rule says, including its convergence check; that cap never converts unresolved findings or incomplete inspection into acceptance. Stop blocked when required proof or approval cannot be obtained.
