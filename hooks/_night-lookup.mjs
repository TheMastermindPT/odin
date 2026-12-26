// _night-lookup.mjs: the night that counts for a hook event, and the list it keeps. In a
// submodule the night of the repository around it counts too (night.mjs nightAround).
// Nothing here throws.
//
// Importable: POLICY, nightAt, nightOverQuestion, runHint, listed, deny.

import { gitFoldersOf, repoRootOf } from "../skills/_shared/main-checkout.mjs";
import { nightAround, nightHome, postpone } from "../skills/_shared/night.mjs";
import { realPath, realPosix } from "../skills/_shared/real-path.mjs";
import { eventCwd } from "./_guidance-seen.mjs";

/** What every denial of the night says of itself. */
export const POLICY = "This is policy, not a failure.";

const messageOf = (error) => error?.message ?? String(error);

/** The night that counts at `cwd`, with the `common` dir that keeps it. Where no git folder
    is found, no night can have been turned on. */
export const nightAt = (cwd) => {
	try {
		const { common } = nightHome(cwd);
		return common === undefined
			? { on: false, problem: null }
			: nightAround(common);
	} catch (error) {
		return { on: false, problem: messageOf(error) };
	}
};

/** The night that denies the panel of the PreToolUse `event`, or null when the panel opens,
    if it is one. A session of `odin run` has no panel (src/run-host.ts). Two hooks ask
    this: one denies the panel, the other then records no open question. */
export const nightOverQuestion = (event) => {
	if (process.env.ODIN_RUN === "1") return null;
	if (event?.tool_name !== "AskUserQuestion") return null;
	if (!Array.isArray(event.tool_input?.questions)) return null;
	const night = nightAt(eventCwd(event));
	return night.on ? night : null;
};

/** What a window that stands still at a question is told of the way that goes on alone, with
    the command for the worktree of `cwd`: `odin run` works in a linked one only. */
export const runHint = (cwd) => {
	const root = repoRootOf(realPath(cwd));
	const isLinked = root !== null && gitFoldersOf(root).linked === true;
	const command = isLinked
		? `odin run in ${realPosix(root)}`
		: 'odin run --worktree="<path>" with the linked worktree of the feature';
	return `A window stops at such a question all night; for a feature of odin the run that goes on by the rules of the night is ${command}. When nothing is uncommitted there, start it in the background, work in that worktree no more, and end the turn.`;
};

/** Puts the line that `lineOf()` makes on the list of a night that is on, or whose start is
    not known: a sentence with its number after `placed`, or that it could not be put
    there. */
export const listed = ({ common, from }, placed, lineOf) => {
	try {
		const since = from ?? new Date(0);
		return `${placed} as #${postpone(common, lineOf(), since)} (odin night list).`;
	} catch (error) {
		return `It could NOT be put on the developer's list (${messageOf(error)}): name it in your last message.`;
	}
};

/** The output of a PreToolUse hook that denies its call. */
export const deny = (reason) => ({
	permissionDecision: "deny",
	permissionDecisionReason: `[odin-hook] ${reason}`,
});
