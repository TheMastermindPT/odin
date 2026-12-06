// guidance-reset.mjs — PreCompact and SessionStart(compact) hook: forgets which shadow
// guidance inject-guidance.mjs told this Claude session (every agent's markers), since
// a compaction may drop it from context; the next touch of a file tells it again.
// Pure fs (_guidance-seen.mjs): the repository is found from the event's cwd, else the
// hook's own working folder (eventCwd, the same start inject-guidance uses).
//
// Silent when there is nothing to forget or no repository. A reset that did not happen
// is said (degrade-distinguishes-broken): an event that is not JSON, one with no
// session_id, a session folder that cannot be deleted, a seen-marks folder that is not
// safe to delete under, or an internal error (an fs error while finding the
// repository). On SessionStart it is said through additionalContext; on PreCompact
// (where Claude reads no hook output) or an event that names neither, on stderr. Never
// blocks; always exits 0.

import { readFileSync } from "node:fs";
import { isMain } from "../skills/_shared/is-main.mjs";
import {
	commonDirOf,
	eventCwd,
	forgetSession,
	repoRootOf,
} from "./_guidance-seen.mjs";
import { sanitizeForContext, tellClaude } from "./_shared.mjs";

/** Why this session's markers could not be forgotten, or "" when they were (or there
    were none to forget). */
const resetProblem = (event) => {
	if (typeof event !== "object" || event === null)
		return "the hook event is not a JSON object";
	const sessionId = event.session_id;
	if (typeof sessionId !== "string" || sessionId === "")
		return "the hook event has no session_id";
	const root = repoRootOf(eventCwd(event));
	if (root === null) return "";
	const { common, problem } = commonDirOf(root);
	return problem ?? forgetSession(common, sessionId) ?? "";
};

/** `{ event, problem }` for the event on stdin; problem is "" when the reset happened
    or had nothing to do. Never throws. */
const readAndReset = () => {
	let event;
	try {
		event = JSON.parse(readFileSync(0, "utf-8"));
	} catch {
		return { event: undefined, problem: "the hook event is not valid JSON" };
	}
	try {
		return { event, problem: resetProblem(event) };
	} catch (error) {
		return {
			event,
			problem: `internal error (${error?.code ?? error?.message ?? error})`,
		};
	}
};

if (isMain(import.meta.url)) {
	const { event, problem } = readAndReset();
	if (problem !== "") {
		const text = `[odin-hook] guidance not reset: ${sanitizeForContext(problem)}`;
		if (event?.hook_event_name === "SessionStart")
			tellClaude("SessionStart", text);
		else process.stderr.write(`${text}\n`);
	}
}
