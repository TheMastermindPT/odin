// tests/helpers/deep-review-refs.mjs — W4-T1 A moved blocks verbatim out of
// skills/deep-review/SKILL.md into references/. A prose pin on a moved rule reads
// the reference file, and checks SKILL.md still points at the section holding it.
// The skill-agnostic readers live in skill-refs.mjs (W4-T2).

import { skillCorpus, skillFile } from "./skill-refs.mjs";

export { pointerTo } from "./skill-refs.mjs";

/** The raw text of one deep-review reference file. */
export const deepReviewRef = (name) =>
	skillFile("deep-review", `references/${name}`);

/** deep-review's whole instruction corpus: SKILL.md, then every reference file,
    as `{ file, text }` with `file` relative to the skill (W4-T1 T3). */
export const deepReviewCorpus = () => skillCorpus("deep-review");
