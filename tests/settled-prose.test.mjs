// tests/settled-prose.test.mjs — the W3 F4 settled prose, wired verbatim (the prose
// owner's wording): the hooks.json description, docs/reference.md's local-state and hooks
// bullets, the multi-target `structural.mjs` and `scan-errors:` lines of deep-review's
// discovery map and architectural-review's tool ingestion, the scout-mode `odin packet`
// line of the W1 design, and the shadow-guidance containment notes of candidate-workflow.md.
// Each key sentence is pinned exactly once. (The candidate-workflow paragraphs are also
// pinned whole by the status-modes, decide, map-board, map-github and annotate prose tests;
// validate's `uncertain` sentence by reprove-red-child-records.test.mjs.)

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel) =>
	readFileSync(new URL(`../${rel}`, import.meta.url), "utf-8").replace(
		/\r\n/g,
		"\n",
	);

const count = (text, piece) => text.split(piece).length - 1;

/** Every piece appears in `rel` exactly once. */
const once = (rel, pieces) => {
	const text = read(rel);
	for (const piece of pieces) expect(count(text, piece), piece).toBe(1);
};

describe("W3 F4 settled prose, verbatim", () => {
	it("hooks.json: the description names the outward GitHub writes and the shadow guidance hooks", () => {
		const { description } = JSON.parse(read("hooks/hooks.json"));
		for (const piece of [
			"GitHub writes including odin map publish --apply and odin evidence --post, cross-model sends with odin cross run",
			"opt-in shadow guidance injection on file touches and compaction seen-mark reset, artifact validation",
		])
			expect(count(description, piece), piece).toBe(1);
		expect(description).not.toContain("—");
	});

	it("docs/reference.md: the local state and hooks bullets name the shadow guidance seen-marks", () => {
		once("docs/reference.md", [
			"  - `<git-common-dir>/odin/` (local cycle timing shards under `cycles/`, the proof record under `proof/`, the runs of `odin queue` in `suite/runs.jsonl`, the copies `odin preserve` makes under `preserved/`, diffs for review packets under `patches/`, open-question markers under `asks/`, the list and the choices of `odin night` under `night/`, with the choices that a reviewer named as open in a contract, what `odin run` started and the questions it asked under `run/`, with the prompt and the output of a session only until its turn ended, the newest answer to each overlap question under `overlap-answers/` (label and time only), the questions for approvals and acceptances that Odin printed under `questions/` pruned after 14 days, with the text of the contract each covers, your answers to them and each `Request changes` under `answers/` pruned after 2 days (labels and hashes, never typed words), the whole list of missing proofs behind a shortened question of `odin accept --unproven` under `unproven/`, prompt byte counts without prompt text, opt-in shadow guidance seen-marks under `guidance-seen/` pruned after 7 days, the review record under `proof/reviews/` (hashes, fixed words and counts, never a finding), pending `/odin:issue` drafts, and the opt-in facts shadow log `facts-shadow.jsonl`; never committed).",
			"opt-in shadow guidance seen-mark reset after compaction, and pending `/odin:issue` drafts.",
			"  - `PreToolUse`: read-only rules for Odin's reviewer subagents, denial of secret-file reads, explicit confirmation before outward actions",
			"computed `odin` subcommands, and `xargs odin`, plus, only in a repository with an `.odin/` folder or a worktree of one, branch creation and commits on a branch you have not approved), and local cycle timing.",
			"opt-in shadow guidance injection (inactive unless `.odin/config.json` enables shadow mode), and local cycle timing.",
			"`PreCompact`: saves session state and resets shadow guidance seen-marks before compaction.",
		]);
		expect(read("docs/reference.md")).not.toContain(
			"prompt byte counts — never prompt text —",
		);
	});

	it("deep-review's discovery map: several targets, and scan-errors is a partial scan", () => {
		once("skills/deep-review/references/discovery-map.md", [
			"--tool opengrep --config auto <target>...` (accepts one or more positional targets scanned together;",
			"A `scan-errors: <n>; first: <msg>` header line means a partial scan, never clean: record the count and first error in the row.",
			"(bad lang or rule, missing target, tool crash) is never an empty row",
			"Opengrep with a local `--config` that fails also answers `broken:`: record it the same way rather than omitting the row.",
		]);
	});

	it("architectural-review's tool ingestion: several targets, and scan-errors is never clean", () => {
		once("skills/architectural-review/references/tool-ingestion.md", [
			"--lang <l> <target>...` (accepts one or more positional targets scanned together), giving a structural occurrence count that beats a regex grep.",
			"(bad `--lang`, bad rule, missing target, tool crash) is a failed count, never `matches: 0`",
			"or a `scan-errors: <n>; first: <msg>` header line (files opengrep could not parse or scan) makes the count partial or untrustworthy, never clean, so refine the pattern or record the partial scan before using it.",
		]);
	});

	it("the W1 design: scout mode's flags, and --graph with scout is a usage error", () => {
		once("docs/design/w1-cli-and-slices.md", [
			"(`--mode scout` takes `--slice-file`, optional `--base`, `--trigger`, `--seam-fit`, `--do-not-read`, `--for-cross`, and `--out`; passing `--graph` with `--mode scout` is a usage error, exit 2).",
		]);
	});

	it("maps-and-guidance.md: the shadow injector refuses symlinked folders and prunes only session directories", () => {
		once("skills/_shared/maps-and-guidance.md", [
			"and refusing symlinked `.git`, `.odin`, or guidance folders)",
			"pruned after 7 days (deleting only real 32-hex session directories)",
			"and re-checks the map before PATCHing any existing issue titles (stopping as `broken` with `no title updated:` if the re-check fails).",
			"returns `uncertain` with nothing written when `gh` is unavailable or zero issues match, returns `broken` when more than 1000 issues match,",
		]);
	});
});
