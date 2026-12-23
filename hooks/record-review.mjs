// record-review.mjs: PostToolUse (SubagentHandback) and SubagentStop hook. When a slice
// reviewer hands back or stops, it appends one line to the review record
// (skills/_shared/review-record.mjs): what the report says, read strictly
// (review-report.mjs), and which packet it is on. Never a finding, a prompt or a path.
//
// In auto mode an agent ends by calling SubagentHandback, and the call's `message` is its
// report; else its closing text is (subagent-event.mjs agentReport). An agent that handed
// back also stops: that second event says the same, so it adds no line.
//
// It never blocks and prints nothing on success. A failure is one line on stderr and exit
// 0; the review then reads as not on record, which asks a person.

import { readFileSync } from "node:fs";
import {
	readReviewRecord,
	reviewShard,
} from "../skills/_shared/review-record.mjs";
import {
	REVIEW_ROLES,
	reportedPacket,
	reportProof,
	reviewReport,
} from "../skills/_shared/review-report.mjs";
import { appendShardLine } from "../skills/_shared/shard-line.mjs";
import { agentReport } from "../skills/_shared/subagent-event.mjs";
import { limitGitTime, runGit } from "./_git-branch.mjs";
import { bareAgentName } from "./_shared.mjs";

/** How the event carries a report and its text ("" when there is none), or null when it
    is another event. */
function reportIn(event) {
	if (event.hook_event_name === "SubagentStop")
		return { via: "stop", text: agentReport(event).text };
	if (event.tool_name !== "SubagentHandback") return null;
	const message = event.tool_input?.message;
	return { via: "hand-back", text: typeof message === "string" ? message : "" };
}

/** The top level and the common git folder of `dir`, or null outside a repository. */
function placeOf(dir) {
	const res = runGit(dir, [
		"rev-parse",
		"--path-format=absolute",
		"--show-toplevel",
		"--git-common-dir",
	]);
	if (res.error) throw new Error(`git could not run (${res.error})`);
	if (/not a git repository/.test(res.err)) return null;
	const [top, common] = res.out.split(/\r?\n/);
	if (res.status !== 0 || !common)
		throw new Error(`git: ${res.err.split("\n")[0] || "no work tree"}`);
	return { top, common };
}

/** What the report says of the packet it names (reportProof). */
function proofOf(text, sha, records) {
	const packet = records.find(
		(r) => r.kind !== "review" && r.packet_sha256 === sha,
	);
	// Its own mode and candidate are kept, though nothing can be compared.
	if (packet === undefined) {
		const none = { lines: -1 };
		return { ...reportProof(text, none), read: "unknown-packet" };
	}
	return reportProof(text, packet);
}

const SAID = [
	"role",
	"agent_id",
	"packet_sha256",
	"read",
	"inspection",
	"blockers",
	"needs_run",
];
const saysTheSame = (a, b) => SAID.every((field) => a[field] === b[field]);

function record(event) {
	const role = bareAgentName(event.agent_type);
	if (!REVIEW_ROLES.includes(role)) return;
	const report = reportIn(event);
	if (report === null) return;
	const place = placeOf(event.cwd ?? process.cwd());
	if (place === null) return;
	const { via, text } = report;
	const { records } = readReviewRecord(place.common);
	const sha = reportedPacket(text);
	const line = {
		schema: 1,
		at: new Date().toISOString(),
		kind: "review",
		role,
		agent_id: typeof event.agent_id === "string" ? event.agent_id : null,
		via,
		packet_sha256: sha,
		...proofOf(text, sha, records),
		...reviewReport(role, text),
	};
	const isTold = via === "stop" && records.some((r) => saysTheSame(r, line));
	if (!isTold) appendShardLine(reviewShard(place.common, place.top), line);
}

try {
	limitGitTime(5_000);
	record(JSON.parse(readFileSync(0, "utf-8")));
} catch (error) {
	process.stderr.write(
		`[odin-hook] review not recorded: ${String(error?.message ?? error).split("\n")[0]}\n`,
	);
}
process.exitCode = 0;
