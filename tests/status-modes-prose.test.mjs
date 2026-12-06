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
	'`odin status --all` prints a read-only fleet view across every worktree (`git --no-optional-locks worktree list --porcelain`), resolving `.odin/` from the main checkout when a linked worktree\'s `.odin/` is absent or gitignored while keeping unreadable, bare, or prunable worktrees visible as `unknown (<why>)`. Per worktree it reports `waiting_on` (`human (asked <age> ago)` when an open ask marker is newer than the worktree\'s latest dated cycle record, else `lead` on a pending handoff or a `reconcile`, `approve`, or `re-approve` targeting `.odin/artifacts/**`, `.odin/decisions/**`, `docs/maps/**`, `docs/spec/**`, or `docs/adr/**`, else `unknown`), offline `behind_base` against `@{upstream}`, else `origin/HEAD`, else `main` (always naming the compared ref, listing target-changed spec, brief, and decision paths since merge-base, and noting `fetch to see newer remote changes`), and `rebase` (`ready`, `blocked (<files>)` only when a dirty or untracked file also changed on target since merge-base, or `unknown`). Across the fleet it flags concrete write-set overlaps between branch-owned active slices (`current_by: "branch"`) and brief drift where distinct worktrees hold different `intent.md` hashes for the same feature. `odin status --brief` prints a deterministic 4-line summary for Lead and worker handoffs: (1) branch, short SHA, and dirty counts; (2) latest `preflight` and `reprove-red` verdicts from `<git-dir>/odin/verdicts.jsonl` (marked `stale` when `HEAD` moved past the recorded commit, `(pin)` for `--expect green`, `unavailable: no verdict recorded` when absent, or `broken: <why>` when unreadable); (3) committed touched-file count and top 3 paths since merge-base (or `unavailable` with no base ref or commit); and (4) `next` action, `decisions` count since the brief last changed (with a `(N unreadable)` suffix when corrupt log files were skipped, or `broken` when the log home cannot be read), and a warning when any approved file has `provenance: "none"`. Passing `--all` and `--brief` together is broken (exit 2).';

describe("W3c Slice 3 prose, verbatim at its anchor", () => {
	it("candidate-workflow.md: the status-modes paragraph follows the status paragraph, before the odin decide paragraph", () => {
		const text = read("skills/_shared/candidate-workflow.md");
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
