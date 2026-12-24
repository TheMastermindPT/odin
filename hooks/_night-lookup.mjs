// _night-lookup.mjs: the night that counts for a hook event, and the list it keeps. In a
// submodule whose own night is off, the night of the repository around it counts; finding
// that takes one git call. Nothing here throws.
//
// Importable: POLICY, nightAt, nightAround, isSubmodule, listed, deny.

import { nightHome, postpone, readNight } from "../skills/_shared/night.mjs";
import { limitGitTime, runGit } from "./_git-branch.mjs";

/** What every denial of the night says of itself. */
export const POLICY = "This is policy, not a failure.";

const messageOf = (error) => error?.message ?? String(error);

/** readNight for the repository `cwd` is in, with its `common` dir. Where no git folder
    is found, no night can have been turned on. */
export const nightAt = (cwd) => {
	try {
		const { common } = nightHome(cwd);
		return common === undefined
			? { on: false, problem: null }
			: { common, ...readNight(common) };
	} catch (error) {
		return { on: false, problem: messageOf(error) };
	}
};

/** Does git keep the night's `common` for a submodule, inside another repository's? */
export const isSubmodule = ({ common }) =>
	/[\\/]modules[\\/]/.test(common ?? "");

const SUPERPROJECT_MS = 1_000;

/** `night`, or, when it is off in a submodule at `cwd`, a night that is on in the
    repository around it. */
export const nightAround = (night, cwd) => {
	if (night.on || !isSubmodule(night)) return night;
	limitGitTime(SUPERPROJECT_MS);
	const top = runGit(cwd, ["rev-parse", "--show-superproject-working-tree"]);
	if (top.status !== 0 || top.out === "") return night;
	const outer = nightAround(nightAt(top.out), top.out);
	return outer.on ? outer : night;
};

/** Puts the line that `lineOf()` makes on the list of a night that is on: a sentence with
    its number after `placed`, or that it could not be put there. */
export const listed = ({ common, from }, placed, lineOf) => {
	try {
		return `${placed} as #${postpone(common, lineOf(), from)} (odin night list).`;
	} catch (error) {
		return `It could NOT be put on the developer's list (${messageOf(error)}): name it in your last message.`;
	}
};

/** The output of a PreToolUse hook that denies its call. */
export const deny = (reason) => ({
	permissionDecision: "deny",
	permissionDecisionReason: `[odin-hook] ${reason}`,
});
