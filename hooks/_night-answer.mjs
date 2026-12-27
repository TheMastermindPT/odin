// _night-answer.mjs: how the outward-action hook answers a question it has, by day and
// while `odin night` is on (skills/_shared/night.mjs), when nobody is there to answer:
//   night off                    it asks, as always; a state file that cannot be used
//                                counts as off, and the question names it
//   an action that leaves the    denied and put on the night's list, once a night for the
//   computer                     same folder, branch and command
//   any other question           denied with its reason and what to do instead; not listed
// One action that leaves the computer decides for its whole command, whatever local ones
// come before it. In a session of `odin run`, where the hook asks nothing, the night denies
// only such commands and those it cannot read, so a local commit passes there; and `odin
// cross run` passes too when the developer turned the night on with `--cross`. There a
// state file that cannot be used counts as on: nobody would see the question.
//
// The hook loads this file only once it has a question (in such a session, always), so a
// command it lets pass costs nothing more. Nothing here throws: a failure must end in a
// question or a denial, never in silence.
//
// Importable: windowAnswer, runAnswer.

import { clockOf } from "../skills/_shared/night-times.mjs";
import { eventCwd } from "./_guidance-seen.mjs";
import { kindsOf, nightLine } from "./_night-line.mjs";
import { deny, listed, nightAt, POLICY } from "./_night-lookup.mjs";

// The outward kinds that change only this computer.
const LOCAL_KINDS = new Set([
	"branch creation",
	"branch deletion",
	"worktree creation",
	"gh pr checkout",
	"gh run download",
	"gh repo clone",
]);

const NOTHING_RAN =
	"Nothing of this command ran: if it also held local steps, run those on their own.";

/** How a denial begins to say why. */
const stateOf = ({ on, until, problem }) =>
	on
		? `The night is on until ${clockOf(until)}`
		: `Whether the night is on cannot be told (${problem})`;

const postponedText = (input, actions, night) =>
	[
		`outward action: ${kindsOf(actions)}.`,
		`${stateOf(night)}, so this is postponed.`,
		POLICY,
		listed(night, "It is on the developer's list", () =>
			nightLine(input, actions),
		),
		NOTHING_RAN,
		"Do not retry it, change its flags or use another tool for it.",
		"Go on with local work on the approved branch, or end the turn.",
	].join(" ");

const LATER =
	"Leave it for the developer in the morning: name it in your last message, and go on with other local work.";
const ON_APPROVED =
	"Work on a branch that is already approved, where commits pass; if there is none, leave the changes uncommitted and say so in your last message.";
const PLAINLY =
	"Write the command in plain words the hook can read, one step for each command, with nothing computed; if that is not possible, leave the step out and name it in your last message.";

/** Whether `reason` says that the hook cannot read the command. */
const isUnread = (reason) => reason?.startsWith("broken input: ") === true;

/** What to do instead of what `reason` asks about. */
const insteadOf = (reason) => {
	if (isUnread(reason)) return PLAINLY;
	const needsBranch = /^commit off |: (?:branch|worktree) creation$/;
	return needsBranch.test(reason) ? ON_APPROVED : LATER;
};

const deniedText = (reason, night) =>
	[
		`${reason}.`,
		`${stateOf(night)} and nobody can answer, so this is denied.`,
		POLICY,
		"It is not on the list of postponed actions.",
		NOTHING_RAN,
		"Do not try the same command again.",
		insteadOf(reason),
	].join(" ");

/** The question of the day, which names a state file that cannot be used. */
const ask = (reason, { problem }) => ({
	permissionDecision: "ask",
	permissionDecisionReason: `[odin-hook] ${reason}${problem === null ? "" : ` (the night counts as off: ${problem})`}`,
});

/** The actions that leave the computer, each `{ kind, dir }`. */
const leaving = (outward) =>
	outward
		.map(({ reason, dir }) => ({ kind: reason.replace(/^.*?: /, ""), dir }))
		.filter(({ kind }) => !LOCAL_KINDS.has(kind));

/** The kind of a send to a second model. */
const CROSS = "odin cross run";
const WITHOUT_CROSS =
	"Go on without the second model, and record its review as unavailable: the reviews that the lane requires stay as they are.";

/** The answer in a session of `odin run`, null for none: only a night that is on, or whose
    state cannot be read, gives one, to an action that leaves the computer and to a command
    that cannot be read, which may hold one. But not to a send to a second model alone when
    the developer let it (`odin night on --cross`). `decide()` gives the reason to ask or
    null. */
export const runAnswer = ({ input, decide, outward }) => {
	const night = nightAt(eventCwd(input));
	if (!night.on && night.problem === null) return null;
	const reason = decide();
	const actions = leaving(outward(reason));
	if (actions.length === 0)
		return isUnread(reason) ? deny(deniedText(reason, night)) : null;
	const isCross = actions.every(({ kind }) => kind === CROSS);
	if (isCross && night.cross === true) return null;
	const text = postponedText(input, actions, night);
	return deny(isCross ? `${text} ${WITHOUT_CROSS}` : text);
};

/** The answer to the event `input` of a window, which the hook has the question `reason`
    about; `outward(reason)` gives every outward action it met, `{ reason, dir }`; `note()`
    gives what the question of the day adds to its reason. */
export const windowAnswer = ({ input, reason, outward, note }) => {
	const night = nightAt(eventCwd(input));
	if (!night.on) return ask(`${reason}${note()}`, night);
	const actions = leaving(outward(reason));
	return deny(
		actions.length === 0
			? deniedText(reason, night)
			: postponedText(input, actions, night),
	);
};
