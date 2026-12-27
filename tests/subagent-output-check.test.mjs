// subagent-output-check.test.mjs — golden-fixture test for subagent-output-check.mjs.
// Pipes synthetic SubagentStop JSON to stdin via spawnSync and asserts output-length
// warnings, error-language detection, and structured-format checks.
//
//   npx vitest run tests/subagent-output-check.test.mjs
//

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	closeSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it } from "vitest";
import { scaled } from "./helpers/timeout.mjs";

// Spawns node/git child processes; give each case room under a parallel run.
const TEST_TIMEOUT = scaled(120_000);

const HOOK = join(
	dirname(fileURLToPath(import.meta.url)),
	"..",
	"hooks",
	"subagent-output-check.mjs",
);

// On GitHub's macOS a 200 KB event sent through spawnSync's pipe now and then never ends, so
// the event comes from a file. Vitest cannot stop a spawnSync: a hook that hangs is ended
// here, and the error names the input that it hung on.
const runHook = (repo, stdin) => {
	const file = join(repo, "event.json");
	writeFileSync(file, JSON.stringify(stdin));
	const event = openSync(file, "r");
	const run = spawnSync("node", [HOOK], {
		cwd: repo,
		encoding: "utf-8",
		stdio: [event, "pipe", "pipe"],
		env: { ...process.env, ODIN_AGENTS_DIR: join(repo, "agents") },
		timeout: scaled(60_000),
		killSignal: "SIGKILL",
	});
	closeSync(event);
	assert.equal(
		run.error,
		undefined,
		`the hook did not end on ${JSON.stringify(stdin).slice(0, 300)}`,
	);
	return run;
};

const mkAgent = (repo, name, effort) => {
	mkdirSync(join(repo, "agents"), { recursive: true });
	writeFileSync(
		join(repo, "agents", `${name}.md`),
		`---\neffort: ${effort}\n---\n`,
	);
};

describe("subagent-output-check", () => {
	// --- Test 1: no agent_type — silent -----------------------------------------
	it(
		"no agent_type: silent exit",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-noagent-"));
			try {
				const { stderr } = runHook(repo, { result: "anything" });
				assert.equal(stderr.trim(), "", "no agent_type: silent");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 2: short output, high effort agent — warns ------------------------
	it(
		"short output, high effort: warns",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-short-"));
			try {
				mkAgent(repo, "claim-verifier", "high");
				const { stderr } = runHook(repo, {
					agent_type: "claim-verifier",
					result: "ok",
				});
				assert.match(
					stderr,
					/WARNING: agent "claim-verifier".*suspiciously short output/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 3: normal output — silent -----------------------------------------
	it(
		"normal output: silent",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-normal-"));
			try {
				mkAgent(repo, "claim-verifier", "high");
				const { stderr } = runHook(repo, {
					agent_type: "claim-verifier",
					result:
						"FINDING Q1 | Verified | the code matches the claim at src/app.ts:42",
				});
				assert.equal(
					stderr.trim(),
					"",
					`normal output should be silent, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 4: output contains error/fallback language — warns -----------------
	it(
		"error language: warns",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-errlang-"));
			try {
				mkAgent(repo, "diff-auditor", "xhigh");
				const { stderr } = runHook(repo, {
					agent_type: "diff-auditor",
					result: "I'm sorry, I cannot complete this analysis due to an error.",
				});
				assert.match(
					stderr,
					/WARNING: agent "diff-auditor" output contains.*error\/fallback/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 5: "I am unable to" fallback language — warns ---------------------
	it(
		"'I am unable to': warns",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-unable-"));
			try {
				mkAgent(repo, "codebase-analyzer", "high");
				const { stderr } = runHook(repo, {
					agent_type: "codebase-analyzer",
					result: "I am unable to analyze this file because it is too large.",
				});
				assert.match(
					stderr,
					/WARNING: agent "codebase-analyzer" output contains.*error\/fallback/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 6: missing structured format — warns ------------------------------
	it(
		"missing structured format: warns",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-nofmt-"));
			try {
				mkAgent(repo, "claim-verifier", "xhigh");
				const { stderr } = runHook(repo, {
					agent_type: "claim-verifier",
					result:
						"Everything looks fine to me, all findings pass verification.",
				});
				assert.match(
					stderr,
					/WARNING: agent "claim-verifier" output missing expected format: FINDING rows/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 7: structured format present — silent -----------------------------
	it(
		"structured format present: silent",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-fmt-ok-"));
			try {
				mkAgent(repo, "diff-auditor", "high");
				const { stderr } = runHook(repo, {
					agent_type: "diff-auditor",
					result: "src/app.ts:42 | if (x > 0) { | Q1 | edge case missed",
				});
				assert.equal(
					stderr.trim(),
					"",
					`pipe-delimited format present, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 7b: claim-verifier rows with only the new verdicts — silent -------
	it(
		"claim-verifier Resolved/Unverifiable rows: silent",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-cv-new-tags-"));
			try {
				mkAgent(repo, "claim-verifier", "high");
				const { stderr } = runHook(repo, {
					agent_type: "claim-verifier",
					result:
						"FINDING Q7 | Resolved | resolved-by: 3a2b1c8 confirmed at tip via git show 3a2b1c8 -- src/services/OrderService.ts:51; the guard is present\n" +
						"FINDING T1 | Unverifiable | release at src/lock.ts:41 schedules the wake-up on a later task; settle with: hold, queue A, release, call B, expect A first",
				});
				assert.equal(
					stderr.trim(),
					"",
					`Resolved/Unverifiable rows are the expected format, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 8: low effort, short output — exempt from length check ------------
	it(
		"low effort, short output: silent (exempt)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-low-ok-"));
			try {
				mkAgent(repo, "codebase-locator", "low");
				const { stderr } = runHook(repo, {
					agent_type: "codebase-locator",
					result: "x",
				});
				assert.equal(
					stderr.trim(),
					"",
					`low effort: exempt from length check, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 9: empty result, high effort — warns ------------------------------
	it(
		"empty result, high effort: warns (no agent output)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-noresult-"));
			try {
				mkAgent(repo, "claim-verifier", "high");
				const { stderr } = runHook(repo, {
					agent_type: "claim-verifier",
					result: "",
				});
				// S28 revision 1 (D28): an event with no agent text says so instead of the 0-chars warning.
				assert.ok(
					stderr.includes(
						'WARNING: agent "claim-verifier" — no agent output in the event (result or last_assistant_message); output checks skipped.',
					),
					`expected the no-output line, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 11: error word deep in output body — silent (head-only scan) -------
	it(
		"error word deep in body: silent (head-only scan)",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-errdeep-"));
			try {
				mkAgent(repo, "codebase-analyzer", "high");
				const padding =
					"### Analysis\n" +
					"- src/app.ts:42 traces the retry loop through the queue consumer\n".repeat(
						5,
					);
				const { stderr } = runHook(repo, {
					agent_type: "codebase-analyzer",
					result:
						padding +
						"Validation errors return 401; the error handling at src/handlers/webhook.js:28 rethrows with cause.",
				});
				assert.equal(
					stderr.trim(),
					"",
					`error vocabulary deep in body must be silent, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 12: output OPENS with failure vocabulary — warns --------------------
	it(
		"failure vocabulary at head: warns",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-errhead-"));
			try {
				mkAgent(repo, "codebase-analyzer", "high");
				const { stderr } = runHook(repo, {
					agent_type: "codebase-analyzer",
					result:
						"Error: timeout while reading the target directory. Partial results follow.\n" +
						"x".repeat(40),
				});
				assert.match(stderr, /output contains.*error\/fallback/);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 13: slice-verifier three-row schema present — silent ----------------
	it(
		"slice-verifier schema present: silent",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-sv-ok-"));
			try {
				mkAgent(repo, "slice-verifier", "xhigh");
				const { stderr } = runHook(repo, {
					agent_type: "slice-verifier",
					result:
						"working notes: commitment C1 satisfied at slice 2 §1\n- Decisions: OK\n- Cross-slice: OK\n- Research: OK",
				});
				assert.equal(
					stderr.trim(),
					"",
					`three-row schema present: silent, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 14: slice-verifier missing rows — warns -----------------------------
	it(
		"slice-verifier missing rows: warns",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-sv-miss-"));
			try {
				mkAgent(repo, "slice-verifier", "xhigh");
				const { stderr } = runHook(repo, {
					agent_type: "slice-verifier",
					result:
						"The slice looks consistent with prior slices and all commitments are satisfied.",
				});
				assert.match(
					stderr,
					/missing expected format: Decisions \/ Cross-slice \/ Research rows/,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Test 15: diff-analyst pipe rows present — silent --------------------------
	it(
		"diff-analyst rows present: silent",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-da-ok-"));
			try {
				mkAgent(repo, "diff-analyst", "high");
				const { stderr } = runHook(repo, {
					agent_type: "diff-analyst",
					result:
						"### src/app.ts\n| src/app.ts:42 | `if (x > 0) {` | 5 | predicate without consumer update |",
				});
				assert.equal(
					stderr.trim(),
					"",
					`diff-analyst rows present: silent, got: ${stderr}`,
				);
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);

	// --- Tests 16-19: the row agents' own format, and answers that gave up --------
	const warnings = (name, result) => {
		const repo = mkdtempSync(join(tmpdir(), "soc-answer-"));
		try {
			mkAgent(repo, name, "high");
			return runHook(repo, { agent_type: name, result }).stderr.trim();
		} finally {
			rmSync(repo, { recursive: true, force: true });
		}
	};
	const table = (cell) =>
		`### src/app.ts\n\n| file:line | verbatim | surface-id | note |\n| --- | --- | --- | --- |\n| ${cell} | \`if (x) {\` | 5 | no consumer |`;

	it.each([
		"`src/app.ts:42`",
		"`src/app.ts:42-50`",
		"src/app.ts:42-50",
		"`src/app.ts:42` (`run`)",
		"`src/app.ts:42` `const done = isDone(x);`",
		"SC1 | handles an empty list | src/app.ts:42",
	])(
		"diff agents, a row at %s: silent",
		(cell) => {
			assert.equal(warnings("diff-analyst", table(cell)), "");
			assert.equal(warnings("diff-auditor", table(cell)), "");
		},
		TEST_TIMEOUT,
	);

	it.each([
		"(no rows)",
		"No rows. No surface matched in cluster 3.",
		"No findings found.",
		"No boundary findings in cluster 2 (error handling).",
		"I found nothing to report in cluster 1.",
		"I found nothing at confidence 8/10 or higher in cluster 1.",
		"I found no security issues in this patch.",
		"No sink in the changed code is reachable.",
	])(
		"diff agents, the explicit empty answer %s: silent",
		(result) => {
			assert.equal(warnings("diff-analyst", result), "");
			assert.equal(warnings("diff-auditor", result), "");
		},
		TEST_TIMEOUT,
	);

	it.each([
		"The change at src/app.ts:42 looks fine and nothing else stands out.",
		"The caller checks no rows, and src/app.ts:42 is where it happens.",
		"| file:line | verbatim | surface-id | note |\n| --- | --- | --- | --- |",
	])(
		"diff agents, no rows and no empty answer, %s: warns",
		(result) => {
			assert.match(
				warnings("diff-analyst", result),
				/missing expected format: pipe-delimited rows/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"an empty answer that gave up, and a claim-verifier without rows: warn",
		() => {
			assert.match(
				warnings("diff-analyst", "No rows. I cannot open the patch file."),
				/possible error\/fallback: "I cannot open"/,
			);
			assert.match(
				warnings("claim-verifier", "No findings in the supplied list."),
				/missing expected format: FINDING rows/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"failure words in a full report: silent; in a short answer: warns",
		() => {
			const opening =
				"Result: failed. I cannot replay the run; unable to find a log.\n";
			const report = (length) => opening.padEnd(length, "src/app.ts:42 ");
			assert.equal(warnings("codebase-analyzer", report(1000)), "");
			assert.match(
				warnings("codebase-analyzer", report(999)),
				/possible error\/fallback: "I cannot"/,
			);
		},
		TEST_TIMEOUT,
	);

	it.each([
		"No findings: the patch file does not exist, so nothing was checked.",
		"No matches. The patch could not be opened and the review was not done.",
		"No rows. I was not able to read the patch.",
		"No findings. Read failed with a timeout.",
		"No issues except src/a.ts:42, which drops the null check.",
		"No findings in cluster 1. In cluster 2, src/a.ts:42 drops the null check and will crash.",
		"The change at src/a.ts:42 now uses `a || b`, which drops zero values.",
		"Started at 10:30 with `rg x | head` and it looks fine.",
		"src/a.ts:42 || src/b.ts:7 is where it happens.",
	])(
		"diff agents, a broken report, %s: warns",
		(result) => {
			assert.match(
				warnings("diff-analyst", result),
				/missing expected format: pipe-delimited rows/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"diff agents, an empty answer that cites a file to explain itself: silent",
		() => {
			assert.equal(
				warnings(
					"diff-analyst",
					"No rows. The new branch at src/a.ts:42 is guarded by the check at src/b.ts:7.",
				),
				"",
			);
		},
		TEST_TIMEOUT,
	);

	it.each([
		["spaces", " "],
		["citations", "a:1"],
		["open brackets", "a:1("],
		["digits", "1"],
		["line ranges", "a:1-1,1"],
	])(
		"diff agents, one 200 KB line of %s: read quickly",
		(_name, part) => {
			const line = `${part.repeat(200_000 / part.length)}x`;
			const start = performance.now();
			assert.match(warnings("diff-analyst", line), /missing expected format/);
			warnings("diff-analyst", `| ${line}`);
			assert.ok(performance.now() - start < scaled(5_000));
		},
		TEST_TIMEOUT,
	);

	it.each([
		"I'm sorry, the target folder is empty.",
		"I cannot open the target folder.",
		"I could not read the target folder.",
		"I was not able to access the target folder.",
		"Error: the target folder is missing.",
	])(
		"a long give-up of an agent without a format, %s: warns",
		(opening) => {
			const long = (text) => text.padEnd(1500, " It holds more words.");
			assert.match(
				warnings("codebase-analyzer", long(opening)),
				/possible error\/fallback/,
			);
			assert.equal(
				warnings("codebase-analyzer", long("x".repeat(250) + opening)),
				"",
			);
		},
		TEST_TIMEOUT,
	);

	// --- Test 10: non-odin agent — silent ---------------------------------------
	it(
		"non-odin agent: silent exit",
		() => {
			const repo = mkdtempSync(join(tmpdir(), "soc-ext-"));
			try {
				const { stderr } = runHook(repo, {
					agent_type: "external-agent",
					result: "nothing of interest",
				});
				assert.equal(stderr.trim(), "", "external agent: silent");
			} finally {
				rmSync(repo, { recursive: true, force: true });
			}
		},
		TEST_TIMEOUT,
	);
});
