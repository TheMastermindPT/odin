// tests/evidence-prose.test.mjs — the W3b Slice 4 prose, wired verbatim (the prose
// owner's wording, each piece pinned exactly once): the pr skill's Read First sentence and
// its `## 2. Build the Body` step, the Evidence Card's footer credit, and the whole CI
// doc docs/ci-evidence-card.md (pinned by its SHA-256). Every `odin evidence` flag the
// CI doc names must be one the command's parser and usage line know, so the doc and the
// CLI cannot drift apart. The copied-plugin smoke must reach the command.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { REQUIRED_COMMANDS } from "../scripts/dev/smoke-copied-plugin.mjs";
import { crossCommand } from "../src/cross.ts";
import { EVIDENCE_OPTIONS, evidenceCommand } from "../src/evidence.ts";
import { FOOTER } from "../src/evidence-card.ts";

const read = (path) =>
	readFileSync(new URL(`../${path}`, import.meta.url), "utf8").replace(
		/\r\n/g,
		"\n",
	);

const SKILL = "skills/pr/SKILL.md";
const DOC = "docs/ci-evidence-card.md";

const P01A =
	"its only files are the evidence card and PR body under the git dir.";

const P01B = [
	"## 2. Build the Body",
	"",
	"From the repository root, first build the machine-verified Evidence Card to the path `git rev-parse --git-path odin/evidence-card.md` prints (it lives under the git dir and is never committed):",
	"",
	"`odin evidence --base <target> --head HEAD [--feature <slug>] [--review <review-path>]... --out <evidence-path>`",
	"",
	'If `odin evidence` exits `2` (`status: "broken"`), report its summary and diagnostics and stop; never write an evidence card by hand.',
	"",
	"Then build the factual PR body, embedding the card right under `## Summary` (smallest visual first):",
	"",
	'`node "${CLAUDE_PLUGIN_ROOT}/skills/_shared/pr-summary.mjs" --base <target> --design <design-path> --validation <report-path> --evidence <evidence-path> [--review <review-path>]...`',
	"",
	"The helper prints the whole factual body. Exit 2 with `pr-summary: broken: <detail>` is a broken input: report the detail and stop; never write a body by hand instead.",
	"",
	"Replace only the two marker lines:",
	"",
	"- `<!-- odin:agent summary -->` with two to four plain sentences on what the feature changes and why, taken from the design's intent.",
	"- `<!-- odin:agent open-decisions -->` with a list of decisions still open for the developer (deferred unlocks, pending manual checks, accepted residual risk named in the design or the reports), or `none`.",
	"",
	"Change no other line: every field inside `## Evidence` is machine-derived, and the lane, slices, reviews, validation, fix rounds and cycle metrics are the helpers'. Write the filled body to the path `git rev-parse --git-path odin/pr-body.md` prints; it lives under the git dir and is never committed. The title is the feature's topic from the design, in the repository's commit-subject style.",
].join("\n");

const P02 =
	"_Generated deterministically by `odin evidence`. Smallest-visual PR layout inspired by Matt Pocock and Dex Horthy._";

const DOC_SHA256 =
	"d35678bbf1702be76d69c1a05066a3e4b3431a5a57e21d8c5dca790268b15515";

const CROSS_FLAGS = ["role"];

const count = (text, piece) => text.split(piece).length - 1;

describe("W3b S4 evidence prose, verbatim", () => {
	it("the pr skill's Read First names both files under the git dir, once, on its line", () => {
		const skill = read(SKILL);
		expect(count(skill, P01A)).toBe(1);
		const line = skill.split("\n").find((l) => l.includes(P01A));
		expect(
			line?.startsWith(
				"READ `${CLAUDE_PLUGIN_ROOT}/skills/_shared/candidate-workflow.md`",
			),
		).toBe(true);
		expect(skill).not.toContain(
			"its only file is the PR body under the git dir.",
		);
	});

	it("the pr skill's step 2 is the evidence-first body, once, right before step 3", () => {
		const skill = read(SKILL);
		expect(count(skill, P01B)).toBe(1);
		const at = skill.indexOf(P01B);
		expect(
			skill
				.slice(at + P01B.length)
				.startsWith("\n\n## 3. Ask Once, Then Send\n"),
		).toBe(true);
		expect(skill.slice(0, at).endsWith("\n\n")).toBe(true);
	});

	it("the card's footer is the credit line", () => {
		expect(FOOTER).toBe(P02);
	});

	it("docs/ci-evidence-card.md is the prose owner's file, byte for byte", () => {
		const sha = createHash("sha256").update(read(DOC), "utf8").digest("hex");
		expect(sha).toBe(DOC_SHA256);
		expect(read(DOC)).toContain("actions/checkout@v7");
	});

	it("W3 F4: the CI doc's new rules are each stated once", () => {
		const doc = read(DOC);
		for (const sentence of [
			"A shallow depth-1 checkout leaves grafted parents and cannot compute `merge-base`.",
			"or when `gh` is unavailable (HTTP 401, bad credentials, offline, or timed out), `odin evidence --post` falls back automatically to `$GITHUB_STEP_SUMMARY`",
			'--head "${{ github.event.pull_request.head.sha }}"',
			"> Use `github.event.pull_request.head.sha` rather than `github.sha`: on `pull_request` events, `github.sha` points to GitHub's synthetic merge commit, which would mark reviews recorded at the PR head commit as `stale`.",
			"searches paginated PR comments authored by the authenticated identity (`github-actions[bot]` in Actions, or the authenticated `gh` user locally)",
			"The `reviews` gate counts only `deep-review`, `arch-review`, and `--role review` cross-model results (never `scout`, `verify`, or `sweep` outputs)",
			'honours the outer `odin cross` envelope (`status: "broken"`, `verdict: "uncertain"`, `verdict: "changes-required"`)',
			"scans both `.odin/artifacts/features/**/reviews/` and `.odin/evidence/**/reviews/`, and accepts absolute paths on `--review`.",
			"Slice contracts and preflights run against `--head` in a temporary detached worktree (never the working tree), and a malformed `.odin-lanes.json` makes the `lane` gate `broken`.",
		])
			expect(count(doc, sentence), sentence).toBe(1);
		expect(doc).not.toContain('--head "${{ github.sha }}"');
	});

	it("every odin evidence flag the CI doc names is one the parser and usage know", () => {
		const doc = read(DOC);
		const flags = [
			...new Set(
				[...doc.matchAll(/(?<![\w-])--([a-z][a-z-]*)/g)].map((m) => m[1]),
			),
		];
		expect(flags).toEqual(
			expect.arrayContaining([
				"base",
				"head",
				"reprove",
				"checks-passed",
				"post",
				"fail-on",
			]),
		);
		// `--role review` names which `odin cross` results the reviews gate counts: an
		// `odin cross` flag, so it must be one that command's usage knows.
		for (const flag of CROSS_FLAGS)
			expect(crossCommand.usage, `--${flag}`).toContain(`--${flag} `);
		for (const flag of flags.filter((f) => !CROSS_FLAGS.includes(f))) {
			expect(Object.keys(EVIDENCE_OPTIONS), `--${flag}`).toContain(flag);
			expect(evidenceCommand.usage, `--${flag}`).toContain(`--${flag}`);
		}
		for (const value of ["failed", "broken"])
			expect(doc).toContain(`--fail-on ${value}`);
		expect(evidenceCommand.usage).toContain("--fail-on failed|broken");
	});

	it("pin 16: the copied-plugin smoke must reach odin evidence", () => {
		expect(REQUIRED_COMMANDS).toContain("evidence");
	});

	it("W4g: the copied-plugin smoke must reach odin surface", () => {
		expect(REQUIRED_COMMANDS).toContain("surface");
	});

	it("W4g: the copied-plugin smoke must reach odin ratchet", () => {
		expect(REQUIRED_COMMANDS).toContain("ratchet");
	});

	it("W4h: the copied-plugin smoke must reach odin migrations", () => {
		expect(REQUIRED_COMMANDS).toContain("migrations");
	});

	it("S2: the copied-plugin smoke must reach odin lessons", () => {
		expect(REQUIRED_COMMANDS).toContain("lessons");
	});
});
