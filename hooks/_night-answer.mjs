// _night-answer.mjs: how the outward-action hook answers a question it has, by day and
// while `odin night` is on (skills/_shared/night.mjs), when nobody is there to answer:
//   night off                    it asks, as always; a state file that cannot be read
//                                counts as off, and the question names it
//   an action that leaves the    denied and put on the night's list, once for the same
//   computer                     folder, branch and command
//   any other question           denied with its reason and what to do instead; not listed
// In a session of `odin run`, where the hook asks nothing, the night denies only the
// actions that leave the computer.
//
// The night is looked up only once there is a question (in such a session, first), so a
// command the hook lets pass costs nothing more. Nothing here throws: a failure must end
// in a question or a denial, never in silence.
//
// Importable: hookAnswer.

import {
	clockOf,
	nightHome,
	postpone,
	readNight,
} from "../skills/_shared/night.mjs";
import { eventCwd } from "./_guidance-seen.mjs";
import { nightLine } from "./_night-line.mjs";

// The outward kinds that change only this computer.
const LOCAL_KINDS = new Set([
	"branch creation",
	"branch deletion",
	"worktree creation",
]);

const POLICY = "This is policy, not a failure.";

const messageOf = (error) => error?.message ?? String(error);

/** readNight for the event's repository, with its `common` dir. Where no git folder is
    found, no night can have been turned on. */
const nightAt = (input) => {
	try {
		const { common } = nightHome(eventCwd(input));
		return common === undefined
			? { on: false, problem: null }
			: { common, ...readNight(common) };
	} catch (error) {
		return { on: false, problem: messageOf(error) };
	}
};

/** Where the action stands on the list: its number, or that it could not be put there. */
const listed = ({ input, kind, folderOf }, { common }) => {
	try {
		const n = postpone(common, nightLine(input, kind, folderOf()));
		return `It is on the developer's list as #${n} (odin night list).`;
	} catch (error) {
		return `It could NOT be put on the developer's list (${messageOf(error)}): name it in your last message.`;
	}
};

const postponedText = (call, night) =>
	[
		`The night is on until ${clockOf(night.until)}, so this is postponed.`,
		POLICY,
		listed(call, night),
		"Nothing of this command ran.",
		"Do not retry it, change its flags or use another tool for it.",
		"Go on with local work on the approved branch, or end the turn.",
	].join(" ");

const LATER =
	"Leave it for the developer in the morning: name it in your last message, and go on with other local work.";
const ON_APPROVED =
	"Work on a branch that is already approved, where commits pass; if there is none, leave the changes uncommitted and say so in your last message.";
const PLAINLY =
	"Write the command in plain words the hook can read, one step for each command, with nothing computed; if that is not possible, leave the step out and name it in your last message.";

/** What to do instead of what `reason` asks about. */
const insteadOf = (reason) => {
	if (reason.startsWith("broken input: ")) return PLAINLY;
	const needsBranch = /^commit off |: (?:branch|worktree) creation$/;
	return needsBranch.test(reason) ? ON_APPROVED : LATER;
};

const deniedText = (reason, night) =>
	[
		`The night is on until ${clockOf(night.until)} and nobody can answer, so this is denied.`,
		POLICY,
		"It is not on the list of postponed actions, and nothing of this command ran.",
		"Do not try the same command again.",
		insteadOf(reason),
	].join(" ");

/** `kind` is the kind of an action that leaves the computer, else null. */
const denialText = (call, reason, kind, night) =>
	kind === null
		? deniedText(reason, night)
		: postponedText({ ...call, kind }, night);

const answer = (permissionDecision, reason) => ({
	permissionDecision,
	permissionDecisionReason: `[odin-hook] ${reason}`,
});

const askText = (reason, { problem }) =>
	problem === null ? reason : `${reason} (the night counts as off: ${problem})`;

/** The hook's answer to a call, null for none. `call`:
    `input` the event; `inRun` whether a session of `odin run` made it; `decide()` the
    reason to ask, or null; `outwardKind(reason)` the kind of an outward reason, or null;
    `folderOf()` the folder an outward action acts in, or undefined. */
export const hookAnswer = (call) => {
	const { input, inRun } = call;
	const known = inRun ? nightAt(input) : null;
	if (known?.on === false) return null;
	const reason = call.decide();
	if (reason === null) return null;
	const outward = call.outwardKind(reason);
	const kind = LOCAL_KINDS.has(outward) ? null : outward;
	if (inRun && kind === null) return null;
	const night = known ?? nightAt(input);
	if (!night.on) return answer("ask", askText(reason, night));
	return answer("deny", `${reason}. ${denialText(call, reason, kind, night)}`);
};
