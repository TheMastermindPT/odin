// end-asks.mjs: Stop, SubagentStop and SessionEnd(clear) hook. Removes the markers of the
// questions this asker asked (skills/_shared/asks.mjs), in whichever worktree: a question
// blocks the turn, so once the asker's own turn has ended, none of its questions waits any
// more, answered or dismissed. Only the asker's own end counts:
//   - Stop, or a `/clear`: the main conversation's questions, never those of a subagent of
//     the session, since a fork asks and runs on beside it (nothing says whether one
//     survives a `/clear`);
//   - SubagentStop: the questions of that subagent (`agent_id`).
//
// Not on any other SessionEnd: a background session can be opened again with its question
// still waiting. Not on UserPromptSubmit: that also runs for scheduled tasks, a background
// agent reporting back and another session's message, and nothing in it tells those from a
// prompt the developer typed.
//
// Runs after every turn, so it is pure fs and starts no git (_guidance-seen.mjs finds the
// repository from the event's cwd). Silent when there is nothing to do; what it could not
// read or delete is said on stderr, and that question stays open. Never blocks; always
// exits 0.

import { readFileSync, rmSync } from "node:fs";
import { askerMarkers } from "../skills/_shared/asks.mjs";
import { isMain } from "../skills/_shared/is-main.mjs";
import { commonDirOf, eventCwd, repoRootOf } from "./_guidance-seen.mjs";

const codeOf = (error) => error?.code ?? error?.message ?? error;

const isName = (value) => typeof value === "string" && value !== "";

const hasNoAgent = ({ agent_id: agent }) => (agent ?? "") === "";

/** True for an event that ends somebody's questions: a Stop or `/clear` of the main
    conversation (one with any `agent_id` is not its own), or a SubagentStop that names
    its subagent. Claude Code's internal agents may send one that names none after every
    turn: it ends nothing, in silence. */
const endsAsks = (event) => {
	const { hook_event_name: name, reason } = event;
	if (name === "SubagentStop") return !hasNoAgent(event);
	const isMainEnd =
		name === "Stop" || (name === "SessionEnd" && reason === "clear");
	return isMainEnd && hasNoAgent(event);
};

/** Whose questions the event ends, `{ session, agent }` (`agent` null for the main
    conversation), `{ problem }`, or null for an event that ends none. */
const askerOf = (event) => {
	if (!endsAsks(event ?? {})) return null;
	const { session_id: session, agent_id: agent } = event;
	if (!isName(session)) return { problem: "the hook event has no session_id" };
	if (hasNoAgent(event)) return { session, agent: null };
	return isName(agent)
		? { session, agent }
		: { problem: "the hook event's agent_id is no text" };
};

/** Removes the asker's markers under `common`: what could not be read or removed. */
const endAsks = (common, asker) => {
	const { files, diagnostics } = askerMarkers(common, asker);
	const problems = [...diagnostics];
	for (const file of files) {
		try {
			rmSync(file, { force: true });
		} catch (error) {
			problems.push(`cannot delete ${file} (${codeOf(error)})`);
		}
	}
	return problems;
};

/** What kept the questions of this event's asker from ending; empty when they ended or
    there was nothing to do. */
const run = (event) => {
	const asker = askerOf(event);
	if (asker === null) return [];
	if (asker.problem) return [asker.problem];
	const root = repoRootOf(eventCwd(event));
	if (root === null) return [];
	const { common, problem } = commonDirOf(root);
	return problem ? [problem] : endAsks(common, asker);
};

/** The problems for the event on stdin. Never throws. */
const readAndRun = () => {
	let event;
	try {
		event = JSON.parse(readFileSync(0, "utf-8"));
	} catch {
		return ["the hook event is not valid JSON"];
	}
	try {
		return run(event);
	} catch (error) {
		return [`internal error (${codeOf(error)})`];
	}
};

if (isMain(import.meta.url))
	for (const problem of readAndRun())
		process.stderr.write(`[odin-hook] questions not ended: ${problem}\n`);
