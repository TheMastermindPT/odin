// record-review.mjs: PostToolUse (SubagentHandback) and SubagentStop hook. When a slice
// reviewer hands back or stops, it appends one line to the review record
// (skills/_shared/review-record.mjs): what the report's one result line says
// (review-report.mjs) and which packet it is on. Never a finding, a prompt or a path.
// The product choices that a reader of a contract names as open are kept apart, with the
// list of the night (skills/_shared/open-choices.mjs).
//
// In auto mode an agent ends by calling SubagentHandback, and the call's `message` is its
// report; else its closing text is (subagent-event.mjs agentReport). An agent that handed
// back also stops: that second event says the same as the agent's own newest line, so it
// adds none. Any other stop is a report of its own, though an older one said the same.
//
// It never blocks and prints nothing on success. A failure is one line on stderr and exit
// 0; the review then reads as not on record, which asks a person.

import { readFileSync } from "node:fs";
import { nightAround } from "../skills/_shared/night.mjs";
import { isNightSession } from "../skills/_shared/night-own.mjs";
import { keepOpen } from "../skills/_shared/open-choices.mjs";
import {
	readIntentPackets,
	readReviewRecord,
	reviewShard,
} from "../skills/_shared/review-record.mjs";
import {
	openLines,
	REVIEW_ROLES,
	readProof,
	reviewReport,
} from "../skills/_shared/review-report.mjs";
import { appendShardLine } from "../skills/_shared/shard-line.mjs";
import { agentReport } from "../skills/_shared/subagent-event.mjs";
import { limitGitTime, runGit } from "./_git-branch.mjs";
import { bareAgentName } from "./_shared.mjs";

const textOr = (value, other) => (typeof value === "string" ? value : other);

/** How the event carries a report and its text ("" when there is none), or null when it
    is another event. */
function reportIn(event) {
	if (event.hook_event_name === "SubagentStop")
		return { via: "stop", text: agentReport(event).text };
	if (event.tool_name !== "SubagentHandback") return null;
	return { via: "hand-back", text: textOr(event.tool_input?.message, "") };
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

/** The commit a report with no result line is of: that of the newest packet whose hash or
    commit its text names, else null. */
const commitNamed = (text, packets) =>
	packets.findLast(
		({ packet_sha256, commit }) =>
			text.includes(packet_sha256) || text.includes(commit.slice(0, 7)),
	)?.commit ?? null;

/** What the record keeps of the report `text`, beside the packets built so far, those of
    candidates and those of intents. */
function saidIn(text, { candidates, intents }) {
	const { lines, last, ...said } = reviewReport(text);
	const packet = [...candidates, ...intents].find(
		(p) => p.packet_sha256 === said.packet_sha256,
	);
	return {
		...said,
		candidate:
			said.result === "no-result-line"
				? commitNamed(text, candidates)
				: said.candidate,
		read:
			packet === undefined
				? "unknown-packet"
				: readProof({ lines, last }, packet),
	};
}

const isSame = (a, b) =>
	Object.keys(b).every(
		(key) => ["at", "via"].includes(key) || a[key] === b[key],
	);

const newestOf = (agent, records) =>
	records.findLast((r) => r.kind === "review" && r.agent_id === agent);

/** Whether `line` is the stop of an agent whose newest line is the same hand-back. */
function isTold(line, records) {
	if (line.via !== "stop" || line.agent_id === null) return false;
	const newest = newestOf(line.agent_id, records);
	return newest?.via === "hand-back" && isSame(newest, line);
}

/** Whether a night is on in the repository, or the session began its turn in one. */
const isNightIn = ({ top, common }) =>
	isNightSession(top, top) || nightAround(common).on;

/** Keeps the product choices that the report `text` on a contract names, for the packet
    that `line` is about; nothing for one that no packet of `intents` is of. */
function keepChoices(place, { line, text, intents }) {
	const packet = intents.find((p) => p.packet_sha256 === line.packet_sha256);
	if (packet === undefined || line.mode !== "intent") return;
	const { role, open_choices: open, small_choices: small } = line;
	keepOpen(place.common, {
		text_sha256: packet.text_sha256,
		role,
		isNight: isNightIn(place),
		lines: openLines(text),
		count: open === null && small === null ? null : (open ?? 0) + (small ?? 0),
	});
}

function record(event) {
	const role = bareAgentName(event.agent_type);
	if (!REVIEW_ROLES.includes(role)) return;
	const report = reportIn(event);
	if (report === null) return;
	const place = placeOf(event.cwd ?? process.cwd());
	if (place === null) return;
	const { via, text } = report;
	const { records } = readReviewRecord(place.common);
	const intents = readIntentPackets(place.common, place.top).records;
	const line = {
		schema: 1,
		at: new Date().toISOString(),
		kind: "review",
		role,
		agent_id: textOr(event.agent_id, null),
		via,
		...saidIn(text, {
			candidates: records.filter((r) => r.kind !== "review"),
			intents,
		}),
	};
	if (isTold(line, records)) return;
	appendShardLine(reviewShard(place.common, place.top), line);
	keepChoices(place, { line, text, intents });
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
