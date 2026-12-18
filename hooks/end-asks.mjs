// end-asks.mjs: Stop and SessionEnd(clear) hook. Removes the markers of the questions
// this session asked (skills/_shared/asks.mjs), in whichever worktree it asked them: a
// question blocks the turn, so once the session's own turn has ended, or the developer
// cleared it, none of its questions waits any more, answered or dismissed.
//
// Not on any other SessionEnd: a background session can be opened again with its question
// still waiting. Not on UserPromptSubmit: that also runs for scheduled tasks, a background
// agent reporting back and another session's message, and nothing in it tells those from a
// prompt the developer typed. A subagent's stop (`agent_id`) ends nothing.
//
// Runs after every turn, so it is pure fs and starts no git (_guidance-seen.mjs finds the
// repository from the event's cwd). Silent when there is nothing to do; what it could not
// read or delete is said on stderr, and that question stays open. Never blocks; always
// exits 0.

import { readFileSync, rmSync } from "node:fs";
import { sessionMarkers } from "../skills/_shared/asks.mjs";
import { isMain } from "../skills/_shared/is-main.mjs";
import { commonDirOf, eventCwd, repoRootOf } from "./_guidance-seen.mjs";

const codeOf = (error) => error?.code ?? error?.message ?? error;

/** True for an event that ends the questions of the session itself. */
const endsAsks = (event) => {
	if (typeof event?.agent_id === "string") return false;
	if (event?.hook_event_name === "Stop") return true;
	return event?.hook_event_name === "SessionEnd" && event.reason === "clear";
};

/** Removes the session's markers under `common`: what could not be read or removed. */
const endAsks = (common, session) => {
	const { files, diagnostics } = sessionMarkers(common, session);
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

/** What kept the questions of this event's session from ending; empty when they ended
    or there was nothing to do. */
const run = (event) => {
	if (!endsAsks(event)) return [];
	const { session_id: session } = event;
	if (typeof session !== "string" || session === "")
		return ["the hook event has no session_id"];
	const root = repoRootOf(eventCwd(event));
	if (root === null) return [];
	const { common, problem } = commonDirOf(root);
	return problem ? [problem] : endAsks(common, session);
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
