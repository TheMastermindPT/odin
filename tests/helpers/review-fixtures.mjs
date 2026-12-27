// tests/helpers/review-fixtures.mjs: made-up reviewer reports and the events that carry
// them, for the review record's tests. The shapes follow the Output sections of
// agents/artifact-code-reviewer.md, artifact-coverage-reviewer.md and slice-verifier.md.

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { contractHash } from "../../skills/_shared/test-contract.mjs";
import { commonDirOf } from "./status.mjs";

export const VERIFIER = "slice-verifier";
export const CODE = "artifact-code-reviewer";
export const COVERAGE = "artifact-coverage-reviewer";
export const ROLES = [VERIFIER, CODE, COVERAGE];

export const HEADER =
	"| plan-loc | codebase-loc | severity | dimension | finding | recommendation |\n| --- | --- | --- | --- | --- | --- |";
export const row = (severity, finding = "it drops the last item") =>
	`| s1 (Test Contract) | src/a.mjs:4 | ${severity} | code-quality | ${finding} | sum every item |`;

/** What a reviewer of the packet `text` at `commit` says of it. */
export const packetIn = (text, sha, commit) => ({
	sha,
	lines: text.split("\n").length - 1,
	last: text.split("\n").findLast((line) => /[\p{L}\p{N}]/u.test(line)),
	commit,
});

/** The fixed line that ends a report on `packet` ({ sha, lines, last, commit }). */
export const resultLine = (
	{ sha, lines, last, commit },
	{
		mode = "candidate",
		inspection = "complete",
		blockers = 0,
		concerns = 0,
		suggestions = 0,
		needsRun = 0,
		openChoices = 0,
		smallChoices = null,
	} = {},
) => {
	const counts = { "open-choices": openChoices, "small-choices": smallChoices };
	const open = Object.entries(counts)
		.map(([name, count]) => (count === null ? "" : ` ${name}=${count}`))
		.join("");
	return `odin-review: mode=${mode} candidate=${commit} inspection=${inspection} blockers=${blockers} concerns=${concerns} suggestions=${suggestions} needs-run=${needsRun}${open} packet=${sha} lines=${lines} last="${last}"`;
};

/** A report on `packet`: its usual parts, `prose` among them, and its result line. */
export const reportOf = (
	role,
	packet,
	{ prose = "", rows = [], ...line } = {},
) =>
	`## 1. Outcome

- **Mode:** candidate. Slice \`s1\`, candidate \`${packet.commit}\`.
- **Inspection:** \`completed\`. Result: \`passed\`, no blocker and 0 violations.

${prose}

- \`needs-run:\` none
- polish: none

${role === VERIFIER ? "- Decisions: OK\n- Cross-slice: OK\n- Research: OK" : [HEADER, ...rows].join("\n")}

${resultLine(packet, line)}
`;

const HOOK = fileURLToPath(
	new URL("../../hooks/record-review.mjs", import.meta.url),
);

/** Runs the review hook on `event` (an object, or raw text) in `dir`. */
export const runHook = (dir, event) => {
	const run = spawnSync(process.execPath, [HOOK], {
		cwd: dir,
		input: typeof event === "string" ? event : JSON.stringify(event),
		encoding: "utf-8",
	});
	return { status: run.status, stdout: run.stdout, stderr: run.stderr };
};

/** The same without waiting for it: a promise of its end. */
export const hookAtOnce = (dir, event) =>
	new Promise((done) => {
		const child = spawn(process.execPath, [HOOK], { cwd: dir });
		child.on("close", done);
		child.stdin.end(JSON.stringify(event));
	});

/** A PostToolUse event of the hand-back call that ends an agent in auto mode. */
export const handBack = (dir, role, message, agent = `agent-${role}`) => ({
	hook_event_name: "PostToolUse",
	session_id: "session-1",
	cwd: dir,
	agent_id: agent,
	agent_type: `odin:${role}`,
	tool_name: "SubagentHandback",
	tool_input: { message },
	tool_response: {},
});

/** The SubagentStop event of an agent that ended in plain text. */
export const stopped = (dir, role, text, agent = `agent-${role}`) => ({
	hook_event_name: "SubagentStop",
	session_id: "session-1",
	cwd: dir,
	agent_id: agent,
	agent_type: `odin:${role}`,
	last_assistant_message: text,
});

export const reviewsDir = (dir) =>
	join(commonDirOf(dir), "odin", "proof", "reviews");

/** The review record of the contract `slice` in `file` at base..commit: its packet, and a
    complete report of every role on it that counts `blockers`. */
export const reviewedAt = (
	dir,
	{ feature = "alpha", slice, file, base, commit },
	blockers = 0,
) => {
	const at = new Date().toISOString();
	const packet_sha256 = createHash("sha256").update(commit).digest("hex");
	const facts = { lines: 9, last_line_sha256: "last" };
	const contract = contractHash(readFileSync(join(dir, file), "utf-8"), slice);
	const lines = [
		{ kind: "packet", feature, slice, contract, base, commit, ...facts },
		...ROLES.map((role) => ({
			...{ kind: "review", role, agent_id: role, via: "stop" },
			...{ candidate: commit, read: "full", result: "read", doubt: null },
			...{ inspection: "complete", blockers, concerns: 0, suggestions: 0 },
			needs_run: 0,
		})),
	];
	const text = lines.map((line) =>
		JSON.stringify({
			schema: 1,
			at,
			mode: "candidate",
			packet_sha256,
			...line,
		}),
	);
	mkdirSync(reviewsDir(dir), { recursive: true });
	appendFileSync(join(reviewsDir(dir), "r.jsonl"), `${text.join("\n")}\n`);
};

/** Every line of the review record of `dir`, parsed. */
export const recorded = (dir) => {
	let names;
	try {
		names = readdirSync(reviewsDir(dir));
	} catch {
		return [];
	}
	return names.flatMap((name) =>
		readFileSync(join(reviewsDir(dir), name), "utf-8")
			.split("\n")
			.filter((line) => line !== "")
			.map((line) => JSON.parse(line)),
	);
};
