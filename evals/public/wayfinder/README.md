# Roadmap review cases

Two small made-up projects for the review mode of `/odin:wayfinder`. They belong
together: a skill that always keeps the order passes the first and fails the second.

| Case | What it checks |
| --- | --- |
| `WRM-1` | restraint: the order is sound, so the review keeps it |
| `WRM-2` | recall: the first real use comes in phase 8 of 10, so the review moves it into the first three, after the one phase that has to come before it |

The ids say nothing about the answer, because the model sees them in its output path.
Both use the same prompt and fail when the run changes its repository
(`checks.repo_unchanged`). Each run seeds its own repository from `fixtures/<case>/tree`.

The grader is tested with hand-written reports in `tests/wayfinder-evals.test.mjs`. A
model run costs tokens and needs separate consent (see `evals/README.md`):

```bash
node evals/harness/run-eval.mjs --case evals/public/wayfinder/WRM-1.json \
  --rundir <eval-workspace>/iteration-1/WRM-1/run-1
```
