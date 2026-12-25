<!-- Read by deep-review SKILL.md only when its branch fires: opt-in cross-model findings at Step 6, a follow-up at Step 9. Content moved verbatim from SKILL.md; apply as written, do not reword. -->

# Optional modes

## Cross-model findings (Step 6)

Any opt-in cross-model findings (`odin cross run --role review --base <BASE> --rev <TIP>` for range reviews, passing `--driver <name>` only when the developer explicitly asked for a second model in this session while `review.cross` is off; or `odin cross schema --role review` + human-approved T3 `delegate_task` + `odin cross ingest --role review --driver t3|agy ...`, saved under `.odin/artifacts/reviews/`, never the sibling-file `Peer-Mirror` lens) enter Step 6 on the same footing: every `ingest_status: "ok"` finding passes through `claim-verifier` before it can reach the final artifact or trigger a fix round. In Step 7, store unique cross-model findings in the deep-review store with `kind: "dr"`, `lens: "X"`, and required `source: "cross:<provider>/<model>"` (cross severities `blocker`, `major`, `minor`, `nit` may be passed as is because `store add` maps them automatically to `critical`, `important`, `suggestion`, `discuss`); if a cross finding duplicates an existing lens finding on the same defect, merge it into that lens finding rather than storing a duplicate record. Ask the developer before any cross-model send, the same as every other cross path; the outward-action hook asks again for `odin cross run`. For a range review, leave out `--packet`: `odin cross run --role review --base <BASE> --rev <TIP>` builds the range packet itself. Start it as a background Bash call and wait for its end: the second model may take up to 40 minutes (`--timeout <ms>` sets another limit), and a call in the foreground is cut off after ten. Record an `unavailable` or `broken` cross run, or one the pre-send gate stopped with `changes-required`, in `## Reconciliation Notes` with its summary, never as "no cross findings".

## Follow-ups (Step 9)

- **Append, never rewrite.** Edit the artifact to add a `## Follow-up {ISO 8601 timestamp}` section. The section heading's timestamp is the append-time record — no frontmatter update needed.
- **Re-dispatch narrowly.** Spawn a single targeted `codebase-analyzer` on the area in question (1 agent max).
- **Retired IDs stay retired.** Findings dropped at Step 6 (Falsified) do not re-enter follow-ups; new findings introduce new IDs with the same lens-prefix scheme (next ordinal).

- **When to re-invoke instead.** If the diff itself changed (new commits, scope shift, different branch), re-run `/odin:deep-review` for a fresh review. After a second fix round, or after fixes picked from a clear review, run it only when the developer asks (`candidate-workflow.md`, **Lanes**). The previous block's `Next step:` stays valid for the existing review.
