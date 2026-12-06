# Gate 2: does this finding describe this defect?

You grade one pair: a code review finding and a known defect. Decide whether the
finding describes the same defect.

Answer `match` when the finding names the same faulty behavior in the same place: the
same wrong result, lost data, crash or exposure, caused by the same code. The wording
may differ, and the finding may describe it more broadly or more narrowly, as long as
a developer who fixed what the finding asks for would fix the defect.

Answer `no-match` when:

- the finding is about a different problem, even in the same file or function;
- the finding only mentions the area without saying what is wrong there;
- the finding states a symptom the defect cannot cause;
- the finding is style, naming or a refactor wish with no faulty behavior.

Judge only the two texts below. Do not guess who wrote the finding or which tool
produced it. If you are unsure, answer `no-match`.

Reply with JSON only: `{ "label": "match" | "no-match", "reason": "<one sentence>" }`.
