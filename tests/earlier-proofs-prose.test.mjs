// tests/earlier-proofs-prose.test.mjs — the workflow and validate text for cross-slice
// proof invalidation (earlier-proofs.mjs), wired verbatim: the candidate workflow says
// what `data.earlier_proofs` means for a slice and how a touch is acknowledged; validate
// says how it is checked. The wording is the prose owner's.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\r\n/g,
		"\n",
	);

const WORKFLOW = `For a feature slice, \`odin preflight\` also checks whether this slice's diff
alters any test owned by an earlier approved slice (\`data.earlier_proofs\`): a
deleted, renamed-away, or skipped/commented-out earlier test (\`state: "lost"\`)
is \`changes-required\` and routes to \`/odin:revise\` (or restoring the test),
except when renamed to a new live test or retired by the approved contract below. A
modified earlier test (\`state: "touched"\`) is \`changes-required\` until you
record why in \`## TDD Evidence (implement)\` (or a passed \`--evidence\` file) as
\`- Touches <slice-id>: <file> :: <test> -- <reason>\` (omit \`:: <test>\` for a
whole-file test; for an intentional title rename, write
\`- Touches <slice-id>: <file> :: <old-test> -> <new-test> -- <reason>\` in
\`## TDD Evidence (implement)\`, since an \`--evidence\` file counts only for this
preflight and later slices do not see it; valid only when \`<new-test>\` exists,
is live at the candidate, is new (not already at the base), and stands for one
lost test only) and run its \`rerun\` command green. An intentional deletion or
removal of an earlier test is acknowledged only when the developer-approved
contract of this slice names \`- Retires <slice-id>: <file> :: <test> -- <reason>\`
(omit \`:: <test>\` for a whole-file test) outside append-only sections: a
retirement written only in TDD evidence, Developer Context, or a \`fix<N>\`
contract never qualifies (put it in the slice's approved contract through
\`/odin:revise\` and accept the slice again). Once acknowledged, a touched,
renamed, or retired earlier proof reads \`uncertain\` so reviewers and validate
can verify the green re-run or approved retirement.
A retirement counts only while its approval has the developer's answer on record:
with none, ask the developer, then run \`odin approve record\` again.
`;

const AUTHORING = `When a slice intentionally retires a test owned by an earlier approved slice (for
example, by removing a state that test depended on), name the retirement inside the
contract text approved by the developer as
\`- Retires <slice-id>: <file> :: <test> -- <reason>\` (omit \`:: <test>\` for a
whole-file test). Because \`odin preflight\` reads retirements only from the approved
contract copy, a retirement in \`## Developer Context\` (including a \`fix<N>\`
contract) or \`## TDD Evidence (implement)\` never qualifies: add it to the slice's
approved contract through \`/odin:revise\` and accept the slice again.
`;

const VALIDATE =
	"Check cross-slice proof preservation from `odin preflight`'s `data.earlier_proofs` (for a feature slice, and across every accepted slice in final combined validation): run every `touched` (including renamed `T -> T2`) test's `rerun` command against the candidate or integrated tree and confirm it passes green with a recorded `- Touches <slice-id>: <file> [:: <test>[ -> <new-test>]] -- <reason>` entry in TDD evidence, and verify any `retired` earlier proof is named as `- Retires <slice-id>: <file> [:: <test>] -- <reason>` in the slice's approved contract copy (when re-running an older preflight through a newer commit, a rename or retirement may also come from a later slice approved and accepted between `--base` and `--candidate`). Any `lost` earlier proof, unacknowledged `touched` proof, retirement missing from an approved contract, or failing/unrun `rerun` command blocks validation (`verdict: fail`); an unapproved lost proof routes to `/odin:revise`, never to a waiver.";

const IMPLEMENT =
	"When `data.earlier_proofs` reports a `lost` earlier test, restore it, acknowledge an intentional rename as `- Touches <slice-id>: <file> :: <old-test> -> <new-test> -- <reason>` in `## TDD Evidence (implement)` (valid only when `<new-test>` is new, live at the candidate, not at the base, and stands for one lost test only), or route an unapproved deletion to `/odin:revise` (an intentional retirement counts only when the approved slice contract names `- Retires <slice-id>: <file> :: <test> -- <reason>`); when it reports an unacknowledged `touched` test, record `- Touches <slice-id>: <file> :: <test> -- <reason>` (omit `:: <test>` for a whole-file test), run every `touched` or renamed test's `rerun` command (`rerun-earlier:` in CLI output) green, and rerun preflight.";

describe("the earlier-proofs prose", () => {
	it("implement states it at the end of Section 3 step 1, on the same line", () => {
		expect(read("skills/implement/SKILL.md")).toContain(
			`\n1. Run the repository's deterministic checks, without the slow ones, and the slice preflight (shared **Lanes**: \`odin preflight\` for a slice file). A \`changes-required\` or \`broken\` preflight, or a failing check, stops here: fix it before any reviewer (no fix round is spent), or stop blocked. ${IMPLEMENT}\n`,
		);
	});

	it("review-and-integration.md states it after the feature-slice preflight verdicts", () => {
		expect(read("skills/_shared/review-and-integration.md")).toContain(
			`\`data.unchecked\`), \`changes-required\` (exit 1, \`data.findings\`) or \`broken\`.\n${WORKFLOW}For a flat brief:`,
		);
	});

	it("test-contract-authoring.md says where a retirement is approved, after what reopens approval", () => {
		expect(read("skills/_shared/test-contract-authoring.md")).toContain(
			`evidence, never a new behavior.\n\n${AUTHORING}\nThe \`Test:\``,
		);
	});

	it("validate states it as its own paragraph after the re-prove-red one", () => {
		const text = read("skills/validate/SKILL.md");
		expect(text).toContain(
			// The refactor-pin paragraph follows it (tests/refactor-pin-prose.test.mjs).
			`\n\n${VALIDATE}\n\nFor any \`refactor pin\` behavior`,
		);
		const reprove = text.indexOf("\n\nRe-prove red for each slice commit");
		expect(reprove).toBeGreaterThan(-1);
		expect(text.indexOf(VALIDATE)).toBeGreaterThan(reprove);
		expect(
			text.slice(reprove + 2, text.indexOf(VALIDATE)).split("\n\n"),
		).toHaveLength(2);
	});
});
