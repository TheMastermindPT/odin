// _night-answer.mjs: how the outward-action hook answers a question it has, by day and
// while `odin night` is on (skills/_shared/night.mjs), when nobody is there to answer:
//   night off                    it asks, as always; a state file that cannot be used
//                                counts as off, and the question names it
//   an action that leaves the    denied and put on the night's list, once a night for the
//   computer                     same folder, branch and command
//   any other question           denied with its reason and what to do instead; not listed
// One action that leaves the computer decides for its whole command, whatever local ones
// come before it. In a session of `odin run`, where the hook asks nothing, the night denies
// only such commands.
//
// The night is looked up only once there is a question (in such a session, first), so a
// command the hook lets pass costs nothing more. In a submodule whose own night is off, the
// night of the repository around it counts; finding that takes one git call. Nothing here
// throws: a failure must end in a question or a denial, never in silence.
//
// Importable: hookAnswer.

import {
	clockOf,
	nightHome,
	postpone,
	readNight,
} from "../skills/_shared/night.mjs";
import { limitGitTime, runGit } from "./_git-branch.mjs";
import { eventCwd } from "./_guidance-seen.mjs";
import { kindsOf, nightLine } from "./_night-line.mjs";

// The outward kinds that change only this computer.
const LOCAL_KINDS = new Set([
	"branch creation",
	"branch deletion",
	"worktree creation",
	"gh pr checkout",
	"gh run download",
	"gh repo clone",
]);

const POLICY = "This is policy, not a failure.";
const NOTHING_RAN =
	"Nothing of this command ran: if it also held local steps, run those on their own.";

const messageOf = (error) => error?.message ?? String(error);

/** readNight for the repository `cwd` is in, with its `common` dir. Where no git folder
    is found, no night can have been turned on. */
const nightAt = (cwd) => {
	try {
		const { common } = nightHome(cwd);
		return common === undefined
			? { on: false, problem: null }
			: { common, ...readNight(common) };
	} catch (error) {
		return { on: false, problem: messageOf(error) };
	}
};

/** Does git keep `common` for a submodule, inside the folder of another repository? */
const isSubmodule = ({ common }) => /[\\/]modules[\\/]/.test(common ?? "");

const SUPERPROJECT_MS = 1_000;

/** `night`, or, when it is off in a submodule at `cwd`, a night that is on in the
    repository around it. */
const nightAround = (night, cwd) => {
	if (night.on || !isSubmodule(night)) return night;
	limitGitTime(SUPERPROJECT_MS);
	const top = runGit(cwd, ["rev-parse", "--show-superproject-working-tree"]);
	if (top.status !== 0 || top.out === "") return night;
	const outer = nightAround(nightAt(top.out), top.out);
	return outer.on ? outer : night;
};

/** Where the command stands on the list: its number, or that it could not be put there. */
const listed = (input, actions, { common, from }) => {
	try {
		const n = postpone(common, nightLine(input, actions), from);
		return `It is on the developer's list as #${n} (odin night list).`;
	} catch (error) {
		return `It could NOT be put on the developer's list (${messageOf(error)}): name it in your last message.`;
	}
};

const postponedText = (input, actions, night) =>
	[
		`outward action: ${kindsOf(actions)}.`,
		`The night is on until ${clockOf(night.until)}, so this is postponed.`,
		POLICY,
		listed(input, actions, night),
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

/** What to do instead of what `reason` asks about. */
const insteadOf = (reason) => {
	if (reason.startsWith("broken input: ")) return PLAINLY;
	const needsBranch = /^commit off |: (?:branch|worktree) creation$/;
	return needsBranch.test(reason) ? ON_APPROVED : LATER;
};

const deniedText = (reason, night) =>
	[
		`${reason}.`,
		`The night is on until ${clockOf(night.until)} and nobody can answer, so this is denied.`,
		POLICY,
		"It is not on the list of postponed actions.",
		NOTHING_RAN,
		"Do not try the same command again.",
		insteadOf(reason),
	].join(" ");

const answer = (permissionDecision, reason) => ({
	permissionDecision,
	permissionDecisionReason: `[odin-hook] ${reason}`,
});

const askText = (reason, { problem }) =>
	problem === null ? reason : `${reason} (the night counts as off: ${problem})`;

/** The actions that leave the computer, each `{ kind, dir }`. */
const leaving = (outward) =>
	outward
		.map(({ reason, dir }) => ({ kind: reason.replace(/^.*?: /, ""), dir }))
		.filter(({ kind }) => !LOCAL_KINDS.has(kind));

/** The answer to the question `reason`, whose outward `actions` leave the computer. */
const windowAnswer = (input, reason, actions, night) => {
	if (!night.on) return answer("ask", askText(reason, night));
	const text =
		actions.length === 0
			? deniedText(reason, night)
			: postponedText(input, actions, night);
	return answer("deny", text);
};

/** The answer in a session of `odin run`, null for none: only a night that is on, here or
    around a submodule, and an action that leaves the computer give one. */
const runAnswer = ({ input, decide, outward }, cwd) => {
	const own = nightAt(cwd);
	if (!own.on && !isSubmodule(own)) return null;
	const actions = leaving(outward(decide()));
	if (actions.length === 0) return null;
	const night = nightAround(own, cwd);
	return night.on ? answer("deny", postponedText(input, actions, night)) : null;
};

/** The hook's answer to a call, null for none: `input` is its event, `inRun` whether a
    session of `odin run` made it, `decide()` gives the reason to ask or null, and
    `outward(reason)` every outward action it met, `{ reason, dir }`. */
export const hookAnswer = (call) => {
	const { input } = call;
	const cwd = eventCwd(input);
	if (call.inRun) return runAnswer(call, cwd);
	const reason = call.decide();
	if (reason === null) return null;
	const night = nightAround(nightAt(cwd), cwd);
	return windowAnswer(input, reason, leaving(call.outward(reason)), night);
};
