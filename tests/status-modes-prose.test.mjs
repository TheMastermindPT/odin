// tests/status-modes-prose.test.mjs — W3c Slice 3 prose: the `odin status --all` /
// `--brief` paragraph in skills/_shared/candidate-workflow.md, verbatim (byte for byte)
// as a blank-line-separated block between the `odin status` paragraph and the S2
// `odin decide` paragraph.

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel) =>
	readFileSync(new URL(`../${rel}`, import.meta.url), "utf-8").replace(
		/\r\n/g,
		"\n",
	);

const STATUS_MODES =
	'`odin status --all` prints a read-only fleet view across every worktree (`git --no-optional-locks worktree list --porcelain`), resolving `.odin/` from the main checkout when a linked worktree\'s `.odin/` is absent or gitignored while keeping unreadable, bare, or prunable worktrees visible as `unknown (<why>)`. A row shows a feature only when its branch is named by `intent.md`, a slice\'s `build_branch` or a slice\'s acceptance record, so a detached worktree shows none; plain `odin status` and `odin board` keep the most recently changed feature as a fallback, for context only: when no feature names the branch, its step is never the next one, and neither is that of a flat brief that names another branch. On a detached HEAD the next action is `checkout` (check out the branch of the feature), unless something has to be reconciled first. A feature no row shows, unless every slice is accepted or done, is listed once in `fleet.untied` and named on the fleet line (at most five) with the hint to record `build_branch` in its slice. An unfinished or unapproved flat brief belongs to the row of the worktree on the branch it names; with no worktree there, it is listed in `fleet.untied_briefs` and named on the fleet line, and one that names no branch stays on the row of the worktree that holds the `.odin/` folder. Per worktree it reports `waiting_on`, who moves next (`human (asked <age> ago)` when a question asked in that worktree is open, which only its asker, a session or one of its subagents, ends (an edit, a stage, the end of its turn or, for a session, a `/clear`), or `human` with a `reason` and no `asked_at` when a slice awaits acceptance, its acceptance is `void`, or the next step is to `approve` or `re-approve` a file, else `lead` on a pending handoff or a `reconcile` targeting `.odin/artifacts/**`, `.odin/decisions/**`, `docs/maps/**`, `docs/spec/**`, or `docs/adr/**`, which comes before a `void` acceptance, else `agent` with the step as its `reason`, `none` when nothing is in progress in that worktree, or `unknown` with the reason when what decides it cannot be read), offline `behind_base` against `@{upstream}`, else `origin/HEAD`, else `main` (always naming the compared ref, listing target-changed spec, brief, and decision paths since merge-base, and noting `fetch to see newer remote changes`), and `rebase` (`ready`, `blocked (<files>)` only when a dirty or untracked file also changed on target since merge-base, or `unknown`). Across the fleet it flags concrete write-set overlaps between branch-owned active slices (`current_by: "branch"`) and brief drift where distinct worktrees hold different `intent.md` hashes for the same feature. `odin status --brief` prints a deterministic 4-line summary for Lead and worker handoffs: (1) branch, short SHA, and dirty counts; (2) latest `preflight` and `reprove-red` verdicts from `<git-dir>/odin/verdicts.jsonl` (marked `stale` when `HEAD` moved past the recorded commit, `(pin)` for `--expect green`, `unavailable: no verdict recorded` when absent, or `broken: <why>` when unreadable); (3) committed touched-file count and top 3 paths since merge-base (or `unavailable` with no base ref or commit); and (4) `next` action, `decisions` count since the brief last changed (with a `(N unreadable)` suffix when corrupt log files were skipped, or `broken` when the log home cannot be read), and a warning when any approved file has `provenance: "none"`. Passing `--all` and `--brief` together is broken (exit 2).';

describe("W3c Slice 3 prose, verbatim at its anchor", () => {
	it("odin-commands.md: the status-modes paragraph follows the status paragraph, before the odin decide paragraph", () => {
		const text = read("skills/_shared/odin-commands.md");
		expect(text).toContain(
			`never proof; the\ngates above still decide.\n\n${STATUS_MODES}\n\n\`odin decide --target`,
		);
		expect(text.split(STATUS_MODES)).toHaveLength(2);
	});

	it("the key rules are stated: offline base, never omitted, the brief's verdict states, --all with --brief broken", () => {
		for (const rule of [
			"`fetch to see newer remote changes`",
			"visible as `unknown (<why>)`",
			"`unavailable: no verdict recorded` when absent",
			"`(pin)` for `--expect green`",
			'`provenance: "none"`',
			"Passing `--all` and `--brief` together is broken (exit 2).",
			"(with a `(N unreadable)` suffix when corrupt log files were skipped, or `broken` when the log home cannot be read)",
		])
			expect(STATUS_MODES).toContain(rule);
		expect(STATUS_MODES).not.toContain("—");
	});
});
