// _night-line.mjs: what the night's list keeps of one postponed action (night.mjs): when,
// where, on which branch and commit, its kind and its command. A word that holds a token
// (secret-rules.mjs) is redacted; when the rule still hits, as for a private key, which
// spans several words, the whole command is.
//
// Importable: nightLine.

import { realPosix } from "../skills/_shared/real-path.mjs";
import { tokenRuleIds } from "../skills/_shared/secret-rules.mjs";
import { headState, limitGitTime, runGit } from "./_git-branch.mjs";
import { eventCwd } from "./_guidance-seen.mjs";

// A longer command (a pull request's text, a file sent through a tool) is cut.
const MAX_COMMAND = 8_000;
// The answer is printed after these queries, well inside the hook's timeout.
const GIT_MS = 1_500;

const redactedWord = (word) => {
	const [rule] = tokenRuleIds(word);
	return rule === undefined ? word : `[redacted: ${rule}]`;
};

const redacted = (text) =>
	redactedWord(
		text
			.split(/(\s+)/)
			.map((part) => (part.trim() === "" ? part : redactedWord(part)))
			.join(""),
	);

const cut = (text) =>
	text.length <= MAX_COMMAND
		? text
		: `${text.slice(0, MAX_COMMAND)} [cut: ${text.length} characters]`;

/** The command of a shell event; for another tool, its name and input. */
const commandOf = ({ tool_name: tool, tool_input: input }) => {
	if (typeof input?.command === "string") return redacted(input.command);
	// Each text before it is escaped, where a rule could miss a token after a `\n`.
	const shown = JSON.stringify(input ?? {}, (_, value) =>
		typeof value === "string" ? redacted(value) : value,
	);
	return `${tool} ${shown}`;
};

/** The branch and commit checked out at `place`, each null when there is none to read. */
const headAt = (place) => {
	if (place === null) return { branch: null, commit: null };
	limitGitTime(GIT_MS);
	const { branch = null } = headState(place);
	const head = runGit(place, ["rev-parse", "--verify", "--quiet", "HEAD"]);
	return { branch, commit: head.status === 0 ? head.out : null };
};

/** The line for the action `kind` of the hook event `input`, which acts in the folder
    `place` (undefined when the hook cannot tell). */
export const nightLine = (input, kind, place) => {
	const at = place === undefined ? null : realPosix(place);
	return {
		at: new Date().toISOString(),
		folder: realPosix(eventCwd(input)),
		place: at,
		...headAt(at),
		kind: redacted(kind),
		command: cut(commandOf(input)),
	};
};
