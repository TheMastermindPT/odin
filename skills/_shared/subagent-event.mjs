// subagent-event.mjs — the one owner of how odin's SubagentStop checks read their event (D28 of
// .odin/artifacts/designs/2026-10-04_19-05-47_risk-lanes-short-cycles.md).
//
// Claude Code sends a plugin agent's type with its prefix (`odin:claim-verifier`). The report is
// in one of two places: in the `message` of the SubagentHandback call that ends the agent's
// transcript, or, for an agent that ends in plain text, in `last_assistant_message`. Other hosts
// send `result`. After a hand-back, `last_assistant_message` is absent or an earlier text, so
// the call wins over it.
//
// A check that finds no report for an agent it checks must say why, never return silently
// (degrade-distinguishes-broken). An agent that was stopped mid tool call (interrupted, cut
// off) never wrote an answer. subagent-output-check reports that once (STOPPED_MID_TOOL_CALL);
// the row and citation checks then stay quiet instead of repeating it.
//
// Importable: agentReport, STOPPED_MID_TOOL_CALL.

import { readFileSync } from "node:fs";
import { homedir } from "node:os";

const NO_AGENT_OUTPUT =
	"no agent output in the event (result or last_assistant_message)";

export const STOPPED_MID_TOOL_CALL =
	"agent stopped mid tool call before writing an answer";

const EMPTY_HANDBACK = "agent handed back an empty report";

const CANNOT_TELL =
	"cannot tell whether the agent finished: its transcript could not be read or has an unknown shape";

const HANDBACK_TOOL = "SubagentHandback";

const isText = (value) => typeof value === "string" && value.trim() !== "";
const found = (text) => ({ text, missing: "" });
const none = (missing) => ({ text: "", missing });

/** The last assistant entry in a Claude Code subagent transcript, or null. */
function lastAssistantEntry(path) {
	const lines = readFileSync(path.replace(/^~(?=[\\/])/, homedir()), "utf-8")
		.split(/\r?\n/)
		.filter((line) => line.trim());
	for (let i = lines.length - 1; i >= 0; i--) {
		const entry = JSON.parse(lines[i]);
		if (entry?.type === "assistant") return entry;
	}
	return null;
}

/** The content block the agent's transcript ends on; `{}` when it cannot be read or found. */
function lastBlock(path) {
	try {
		return lastAssistantEntry(path).message.content.at(-1) ?? {};
	} catch {
		return {};
	}
}

/** The report in a SubagentHandback call. */
function handedBack(block) {
	const message = block.input?.message;
	if (typeof message !== "string") return none(CANNOT_TELL);
	return isText(message) ? found(message) : none(EMPTY_HANDBACK);
}

/** Why an event without text has none, by the type of the block its transcript ends on. */
const WHY_NO_TEXT = new Map([
	["tool_use", STOPPED_MID_TOOL_CALL],
	["text", NO_AGENT_OUTPUT],
]);

/** The report of an agent whose transcript is at `path`; `text` is the event's own text. */
function transcriptReport(path, text) {
	const block = lastBlock(path);
	if (block.type === "tool_use" && block.name === HANDBACK_TOOL)
		return handedBack(block);
	if (isText(text)) return found(text);
	return none(WHY_NO_TEXT.get(block.type) ?? CANNOT_TELL);
}

/** The agent's report as `{ text, missing }`: `text` is "" exactly when `missing` says why. */
export function agentReport(event) {
	const { result, agent_transcript_path: path } = event;
	const text = event.last_assistant_message;
	if (isText(result)) return found(result);
	if (isText(path)) return transcriptReport(path, text);
	return isText(text) ? found(text) : none(NO_AGENT_OUTPUT);
}
