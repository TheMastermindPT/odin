// subagent-output-check.mjs — SubagentStop hook for odin.
//
// Fires when an odin subagent finishes. Checks that the agent produced
// meaningful output — non-empty for agents that should return results,
// and free of error/fallback language. Advisory only (warns, never blocks).
//
// Reads SubagentStop JSON from stdin; skills/_shared/subagent-event.mjs (D28) finds the
// agent's report in it or in the transcript it names.

import { readFileSync } from "node:fs";

import { agentReport } from "../skills/_shared/subagent-event.mjs";
import { bareAgentName, readAgentFrontmatter } from "./_shared.mjs";

// ---- helpers -------------------------------------------------------------------

// The row agents: a table line (it opens with a pipe) that cites a `file:line`, a line that
// starts with a `file:line` cell (backticks, line ranges and a short bracketed name allowed), or
// an explicit empty answer, which their "emit matches only" rule leads to. An empty answer that
// then names a defect is prose, not rows. The repeats in `pattern` are bounded or cannot
// overlap, so one very long line stays quick.
const DIFF_ROWS = {
	pattern:
		/^[ \t]{0,8}(?:\|.*\S:\d|`?[^\s|`]+:\d+(?:[-,]\d+)*`?[ \t]{0,8}(?:\([^|\n()]{0,80}\)[ \t]{0,8})?\|(?!\|))/m,
	empty:
		/^\W*(?:I found )?no (?:[\w-]+ ){0,3}(?:rows|findings|hits|matches|issues|sinks?)\b|^.{0,40}\b(?:found nothing|nothing to report)\b/i,
	defect:
		/\bexcept (?:for |at |in )?`?[^\s`]{1,200}:\d|:\d+`? (?:drops|loses|breaks|crashes|leaks|skips|overwrites)\b/i,
	label: "pipe-delimited rows (file:line | ...)",
};

// Agents that always produce structured output.
const STRUCTURED_AGENTS = {
	"claim-verifier": {
		pattern:
			/FINDING\s+\S+\s+\|\s+(Verified|Weakened|Falsified|Resolved|Unverifiable)/,
		label: "FINDING rows",
	},
	"diff-auditor": DIFF_ROWS,
	"diff-analyst": DIFF_ROWS,
	"slice-verifier": {
		pattern: /-\s*Decisions:[\s\S]*-\s*Cross-slice:[\s\S]*-\s*Research:/,
		label: "Decisions / Cross-slice / Research rows",
	},
	"peer-comparator": {
		pattern: /(Mirrored|Missing|Diverged|Intentionally-absent)/,
		label: "peer invariant tags",
	},
	"interaction-sweeper": {
		pattern: /(###\s*IX-\d+\s+—|No grounded cross-finding interaction)/,
		label: "IX blocks (or the explicit no-interaction block)",
	},
	"artifacts-locator": { pattern: /\.odin\//, label: "artifact paths" },
};

// An agent that could not do its work, said in the opening of an output of any length.
const GAVE_UP =
	/\bI(?:'m| am) sorry\b|^\W*Error:|\bread failed\b|\b(?:patch|diff)(?: file)? does not exist\b|\b(?:I|patch|diff)(?: file)? (?:cannot|can't|could not|couldn't|(?:was|am) (?:not able|unable) to) (?:be )?(?:open|read|access|load)/i;

// The looser words below describe the code or an honest limit of the review in a full report,
// so only a short answer is scanned for them.
const SHORT_ANSWER = 1000;

// Apology/refusal shapes are meaningful anywhere in a short answer.
const ERROR_PATTERNS = [
	/\bI('m| am) sorry\b/i,
	/\bI (cannot|can't|am unable to)\b/i,
	/\bunable to (complete|process|analyze|find)\b/i,
];

// Generic failure vocabulary is meaningful only at the START of output: an agent that
// OPENS with "Error: ..." failed; one whose 40th row cites an error-handling path did
// not. Scanning the whole body warned on every legitimate error-path analysis (review
// agents discuss errors constantly), which made the advisory permanent noise — a dead
// guardrail.
const HEAD_FAILURE_PATTERNS = [
	/\bno (results|findings|matches) (were |)found\b/i,
	/\b(error|exception|failed|timeout)\b/i,
];
const HEAD_WINDOW = 200;

/** Read hook JSON from stdin. Returns null on empty/invalid. */
function readStdin() {
	try {
		const raw = readFileSync(0, "utf-8").trim();
		return raw ? JSON.parse(raw) : null;
	} catch {
		return null;
	}
}

/** True for an explicit empty answer of a row agent that neither gave up nor names a defect. */
function isHonestEmpty(name, result) {
	const { empty, defect } = STRUCTURED_AGENTS[name] ?? {};
	if (!empty?.test(result)) return false;
	return !GAVE_UP.test(result.slice(0, HEAD_WINDOW)) && !defect.test(result);
}

/** The error/fallback patterns for an output, each with the text it scans. Apology shapes scan
    all of a short answer; generic failure words scan only its head, and not in an explicit
    empty answer ("No findings found"). */
function errorScans(result, isEmptyAnswer) {
	const head = result.slice(0, HEAD_WINDOW);
	const scans = [{ pat: GAVE_UP, text: head }];
	if (result.length >= SHORT_ANSWER) return scans;
	scans.push(...ERROR_PATTERNS.map((pat) => ({ pat, text: result })));
	if (isEmptyAnswer) return scans;
	return [
		...scans,
		...HEAD_FAILURE_PATTERNS.map((pat) => ({ pat, text: head })),
	];
}

/** Check if the output contains error/fallback language. Warns on stderr. */
function checkErrorLanguage(agentType, result, isEmptyAnswer) {
	for (const { pat, text } of errorScans(result, isEmptyAnswer)) {
		if (pat.test(text)) {
			const match = text.match(pat)?.[0] || pat.source;
			process.stderr.write(
				`[odin-hook] WARNING: agent "${agentType}" output contains ` +
					`possible error/fallback: "${match}"\n`,
			);
			return;
		}
	}
}

/** Check that the result is long enough for the agent's effort level.
    Low-effort agents are exempt from the length check. */
function checkLength(agentType, effort, result) {
	if (effort === "low") return;
	if (result.trim().length >= 20) return;
	process.stderr.write(
		`[odin-hook] WARNING: agent "${agentType}" (effort: ${effort}) ` +
			`returned suspiciously short output (${result.length} chars).\n`,
	);
}

/** Check that known structured agents produce their expected format. */
function checkFormat(agentType, name, result) {
	const spec = STRUCTURED_AGENTS[name];
	if (!spec || spec.pattern.test(result)) return;
	process.stderr.write(
		`[odin-hook] WARNING: agent "${agentType}" output missing expected ` +
			`format: ${spec.label}\n`,
	);
}

// ---- main ----------------------------------------------------------------------

function main() {
	const input = readStdin();
	if (!input) return;

	const agentType = input.agent_type;
	if (!agentType) return;

	// A non-string or unknown type finds no agent file and stays silent. The format map uses
	// the bare name (bareAgentName, D28); messages keep the type as received.
	const fm = readAgentFrontmatter(agentType);
	if (!fm) return;
	const name = bareAgentName(agentType);
	const effort = fm.effort || "medium";
	const { text: result, missing } = agentReport(input);
	if (missing) {
		process.stderr.write(
			`[odin-hook] WARNING: agent "${agentType}" — ${missing}; output checks skipped.\n`,
		);
		return;
	}

	const isEmptyAnswer = isHonestEmpty(name, result);
	checkErrorLanguage(agentType, result, isEmptyAnswer);
	if (isEmptyAnswer) return;
	checkLength(agentType, effort, result);
	checkFormat(agentType, name, result);
}

main();
process.exit(0);
