// _night-line.mjs: what the night's list keeps of one postponed command (night.mjs): when,
// where, the branch and commit checked out there, the kinds of its outward actions and its
// text. A word that holds a token (secret-rules.mjs) is redacted; when the rule still hits,
// as for a private key, which spans several words, the whole command is.
//
// The branch is what was checked out, not what the command is about: `unsure` says when
// that may differ (another branch named, several folders, a folder nobody can tell), so
// that the list makes no claim about it. It errs on the side of being unsure.
//
// Importable: nightLine, kindsOf.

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

const PUSH = /\bgit\b[^;&|\n]*?\spush\b([^;&|\n]*)/g;
const HEAD_OPTION = /\bgh\b[^;&|\n]*\s(?:-H|--head)\b/;

/** The refs that the words after a `git push` name: all but the options, redirections and
    the first word, the remote. */
const pushedRefs = ([, rest]) =>
	rest
		.replace(/["']/g, "")
		.split(/\s+/)
		.filter((word) => word !== "" && !/^(?:-|\d*[<>])/.test(word))
		.slice(1);

/** May the command be about a branch other than `branch`, the one checked out? */
const mayNameAnother = ({ command, head }, branch) => {
	if (typeof command !== "string") return head !== undefined && head !== branch;
	const isOwn = (ref) =>
		["HEAD", branch].includes(ref.replace(/^\+/, "").split(":")[0]);
	return (
		HEAD_OPTION.test(command) ||
		![...command.matchAll(PUSH)].flatMap(pushedRefs).every(isOwn)
	);
};

const unsureOf = (dirs, input, branch) => {
	if (dirs.length > 1) return "the command acts in several folders";
	if (dirs[0] === undefined)
		return "odin could not tell which folder the command acts in";
	return mayNameAnother(input.tool_input ?? {}, branch)
		? "the command may be about another branch"
		: null;
};

/** The kinds of `actions`, each once. */
export const kindsOf = (actions) =>
	[...new Set(actions.map(({ kind }) => kind))].join(", ");

/** The line for the hook event `input`, whose outward `actions` are each `{ kind, dir }`
    (`dir` undefined when the hook cannot tell). */
export const nightLine = (input, actions) => {
	const dirs = [...new Set(actions.map(({ dir }) => dir))];
	const isOne = dirs.length === 1 && dirs[0] !== undefined;
	const place = isOne ? realPosix(dirs[0]) : null;
	const head = headAt(place);
	return {
		at: new Date().toISOString(),
		folder: realPosix(eventCwd(input)),
		place,
		...head,
		unsure: unsureOf(dirs, input, head.branch),
		kind: redacted(kindsOf(actions)),
		command: cut(commandOf(input)),
	};
};
