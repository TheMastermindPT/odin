// tests/decide-prose.test.mjs — W3c Slice 2 prose: the 3-part ADR filter and the
// decision log in skills/_shared/decision-ledger.md, and the `odin decide` paragraph in
// skills/_shared/candidate-workflow.md, each verbatim (byte for byte) at its anchor as a
// blank-line-separated block.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel) =>
	readFileSync(new URL(`../${rel}`, import.meta.url), "utf-8").replace(
		/\r\n/g,
		"\n",
	);

const LEDGER =
	"## Standing-decision filter (3-part ADR rule)\n\nOnly tag a decision `scope: standing` when all three hold:\n\n1. **Hard to reverse:** the cost of changing your mind later is meaningful.\n2. **Surprising without context:** a future reader will wonder why it was done this way.\n3. **A real trade-off:** there were genuine alternatives and you picked one for specific reasons.\n\nIf any of the three is missing, do not promote it to `.odin/decisions/<key>.md`. Keep it feature-local, or record it with `odin decide` when the choice needs to survive across sessions and slices without becoming a repo-wide rule.\n\nDay-to-day feature and slice decisions recorded by `odin decide` live under `.odin/decisions/log/` (one immutable dated file per decision). They are deliberately separate from standing decisions in `.odin/decisions/<key>.md`: `regen-decisions-index.mjs` ignores `.odin/decisions/log/`, so log entries never enter `CLAUDE.md` and never act as architectural-review suppressions.";

const WORKFLOW =
	'`odin decide --target <artifact path> --choice "<text>" [--rejected "<text>"]... --owner human|lead --source "<where it was said>" [--cites <path:line>]...` records one durable feature or slice decision as an immutable dated file under `.odin/decisions/log/` (conflict-free across parallel worktrees, separate from standing decisions in `.odin/decisions/<key>.md`, so it never touches `CLAUDE.md`, never suppresses architectural-review findings, and never runs `regen-decisions-index.mjs`). When `.odin/decisions/log/` is gitignored in a linked worktree, `odin decide`, `odin packet`, and `odin status --brief` share one log home in the main checkout so decisions stay visible across worktrees. `--target` must name an existing file under `.odin/artifacts/**`, `docs/spec/**`, or `docs/adr/**`; `--cites` entries use `<repo-relative-path:line>`. It is a judging command: exit 0 (`acceptable`) writes the decision; exit 1 (`changes-required`, nothing written) blocks `--owner human` when no fresh human answer is recorded in this worktree (`last-answer.json` within 15 minutes) or when any field triggers the secret gate (including `ODIN_PRIVATE_TERMS`, reporting `{ field, rule_id }` only, never echoing matched text); exit 2 (`broken`, nothing written) reports bad arguments, missing or disallowed targets, malformed cites, or unreadable git state. Use `--owner human` only in the session and worktree where the human actually answered: a lead or coordinator relays human decisions or logs its own coordination choices with `--owner lead` and never fabricates `--owner human` on another agent\'s behalf. Logged decisions feed `odin packet` in `build`, `intent`, and `candidate` modes (Section 4 "Decisions touching this slice", which prints `- not available: unreadable decision log file(s)` rather than `- none` when corrupt files were skipped, and Section 6 "Already rejected" memory, matched by `--target` and `--cites`, even before code files are touched) and `odin status`; `odin packet --mode scout` never reads `.odin/decisions/log/` so mechanism scouts stay unanchored.';

describe("W3c Slice 2 prose, verbatim at its anchors", () => {
	it("decision-ledger.md: the ADR filter and the log block sit right before Step 1, after the opt-in paragraph", () => {
		const text = read("skills/_shared/decision-ledger.md");
		const anchor = "\n\n## Step 1 — find the standing decisions";
		expect(text).toContain(
			`Promotion is **opt-in by tag** — never auto-prompt.\n\n${LEDGER}${anchor}`,
		);
		expect(text.split(LEDGER)).toHaveLength(2);
	});

	it("candidate-workflow.md: the odin decide paragraph follows the status paragraphs (S3 put the status-modes one between), before the S4a map/board paragraph", () => {
		const text = read("skills/_shared/candidate-workflow.md");
		expect(text).toContain(`\n\n${WORKFLOW}\n\n\`odin map check [<effort>]\``);
		const status = text.indexOf("never proof; the\ngates above still decide.");
		const modes = text.indexOf("\n\n`odin status --all` prints");
		expect(status).toBeGreaterThan(-1);
		expect(modes).toBeGreaterThan(status);
		expect(text.indexOf(WORKFLOW)).toBeGreaterThan(modes);
		expect(text.split(WORKFLOW)).toHaveLength(2);
	});

	it("the key rules are stated: lead never fabricates human, scout never reads the log, regen ignores it", () => {
		expect(WORKFLOW).toContain(
			"never fabricates `--owner human` on another agent's behalf",
		);
		expect(WORKFLOW).toContain(
			"`odin packet --mode scout` never reads `.odin/decisions/log/`",
		);
		expect(LEDGER).toContain(
			"`regen-decisions-index.mjs` ignores `.odin/decisions/log/`",
		);
		for (const piece of [LEDGER, WORKFLOW]) expect(piece).not.toContain("—");
	});

	it("W3 F4: one shared log home, private terms, and unreadable log files are stated", () => {
		for (const rule of [
			"When `.odin/decisions/log/` is gitignored in a linked worktree, `odin decide`, `odin packet`, and `odin status --brief` share one log home in the main checkout so decisions stay visible across worktrees.",
			"(including `ODIN_PRIVATE_TERMS`, reporting `{ field, rule_id }` only, never echoing matched text)",
			"which prints `- not available: unreadable decision log file(s)` rather than `- none` when corrupt files were skipped",
		])
			expect(WORKFLOW).toContain(rule);
	});
});
