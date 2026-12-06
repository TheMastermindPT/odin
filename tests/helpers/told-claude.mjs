// told-claude.mjs — what a hook that exits 0 told Claude.
//
// Claude never reads such a hook's stderr; an advisory hook prints one JSON object on
// stdout whose `hookSpecificOutput.additionalContext` carries the message (tellClaude in
// hooks/_shared.mjs). Tests read the message from there, so a "stays silent" case checks
// the channel Claude reads, not one it ignores.

import assert from "node:assert/strict";

/** The `additionalContext` a hook printed for `event`, or "" for an empty stdout.
    Anything else on stdout (plain text, a second object, another event) fails. */
export function toldClaude(event, stdout) {
	if (stdout === "") return "";
	const { hookSpecificOutput } = JSON.parse(stdout);
	assert.equal(hookSpecificOutput?.hookEventName, event, "hook event name");
	return hookSpecificOutput.additionalContext;
}
