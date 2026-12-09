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
is always \`changes-required\` and routes to \`/odin:revise\` (or restoring the
test); a modified earlier test (\`state: "touched"\`) is \`changes-required\` until
you record why in \`## TDD Evidence (implement)\` (or a passed \`--evidence\` file)
as \`- Touches <slice-id>: <file> :: <test> — <reason>\` (omit \`:: <test>\` for a
whole-file test) and run its \`rerun\` command green. Once acknowledged, it reads
\`uncertain\` so reviewers and validate can verify the green re-run.
`;

const VALIDATE =
	"Check cross-slice proof preservation from `odin preflight`'s `data.earlier_proofs` (for a feature slice, and across every accepted slice in final combined validation): run every `touched` test's `rerun` command against the candidate or integrated tree and confirm it passes green with a recorded `- Touches <slice-id>: <file> [:: <test>] — <reason>` entry in TDD evidence. Any `lost` earlier proof, unacknowledged `touched` proof, or failing/unrun `rerun` command blocks validation (`verdict: fail`); a lost proof routes to `/odin:revise`, never to a waiver.";

const IMPLEMENT =
	"When `data.earlier_proofs` reports a `lost` earlier test, restore it or route to `/odin:revise`; when it reports an unacknowledged `touched` test, record `- Touches <slice-id>: <file> :: <test> — <reason>` (omit `:: <test>` for a whole-file test) in `## TDD Evidence (implement)` or an evidence file, run its `rerun` command (`rerun-earlier:` in CLI output) green, and rerun preflight.";

describe("the earlier-proofs prose", () => {
	it("implement states it at the end of Section 3 step 1, on the same line", () => {
		expect(read("skills/implement/SKILL.md")).toContain(
			`\n1. Run the repository's deterministic checks and the slice preflight (shared **Lanes**: \`odin preflight\` for a slice file). A \`changes-required\` or \`broken\` preflight, or a failing check, stops here: fix it before any reviewer (no fix round is spent), or stop blocked. ${IMPLEMENT}\n`,
		);
	});

	it("review-and-integration.md states it after the feature-slice preflight verdicts", () => {
		expect(read("skills/_shared/review-and-integration.md")).toContain(
			`\`data.unchecked\`), \`changes-required\` (exit 1, \`data.findings\`) or \`broken\`.\n${WORKFLOW}For a flat brief:`,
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
