// _night-line.mjs: what the night's list keeps of one postponed command (night.mjs): when,
// where, the branch and commit checked out there, the kinds of its outward actions and its
// text; and of one question: the same, with the input of AskUserQuestion as its text. A
// word that holds a token (secret-rules.mjs) is redacted; when the rule still hits, as for
// a private key, which spans several words, the whole text is.
//
// The branch is what was checked out, not what the command is about. `unsure` says so for
// the forms looked for here, and no others: several folders or one that cannot be told, a
// `git push` with a ref other than that branch or with `--all`, `--branches` or `--mirror`,
// `-H` or `--head` of gh, a `checkout` or `switch`, GIT_DIR or GIT_WORK_TREE, and the `head` or `branch` of another tool's input.
//
// Importable: nightLine, questionLine, kindsOf.

import { QUESTION } from "../skills/_shared/night.mjs";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { tokenRuleIds } from "../skills/_shared/secret-rules.mjs";
import { headState, limitGitTime, runGit } from "./_git-branch.mjs";
import { eventCwd } from "./_guidance-seen.mjs";

// A longer command (a pull request's text, a file sent through a tool) is cut.
const MAX_COMMAND = 8_000;
// So is each text of a question, which has four questions of four options at most.
const MAX_TEXT = 1_000;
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

const cut = (text, most) =>
	text.length <= most
		? text
		: `${text.slice(0, most)} [cut: ${text.length} characters]`;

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
const MOVES = /\b(?:checkout|switch|GIT_DIR|GIT_WORK_TREE)\b/;

/** The refs that the words after a `git push` name: all but the options, redirections and
    the first word, the remote. */
const pushedRefs = ([, rest]) =>
	rest
		.replace(/["']/g, "")
		.split(/\s+/)
		.filter((word) => word !== "" && !/^(?:-|\d*[<>])/.test(word))
		.slice(1);

/** May the command be about a branch other than `branch`, the one checked out? */
const mayNameAnother = ({ command, ...input }, branch) => {
	if (typeof command !== "string")
		return [input.head, input.branch].some(
			(name) => name !== undefined && name !== branch,
		);
	if (HEAD_OPTION.test(command) || MOVES.test(command)) return true;
	const isOwn = (ref) =>
		["HEAD", branch].includes(ref.replace(/^\+/, "").split(":")[0]);
	return ![...command.matchAll(PUSH)].flatMap(pushedRefs).every(isOwn);
};

/** Does a `git push` in `command` push every branch? */
const pushesAll = ({ command }) =>
	typeof command === "string" &&
	[...command.matchAll(PUSH)].some(([, rest]) =>
		/\s--(?:all|branches|mirror)(?!\S)/.test(rest),
	);

const unsureOf = (dirs, event, branch) => {
	const input = event.tool_input ?? {};
	if (dirs.length > 1) return "the command acts in several folders";
	if (dirs[0] === undefined)
		return "odin could not tell which folder the command acts in";
	if (pushesAll(input)) return "the command pushes other branches too";
	return mayNameAnother(input, branch)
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
		...startOf(input),
		place,
		...head,
		unsure: unsureOf(dirs, input, head.branch),
		kind: redacted(kindsOf(actions)),
		command: cut(commandOf(input), MAX_COMMAND),
	};
};

/** When and where the event came. */
const startOf = (input) => ({
	at: new Date().toISOString(),
	folder: realPosix(eventCwd(input)),
});

const listOf = (value) => (Array.isArray(value) ? value : []);

/** `value` as the list keeps a text of a question; a cut is added to `lost`. */
const textOf = (value, lost) => {
	if (typeof value !== "string") return "";
	const text = redacted(value);
	if (text.length > MAX_TEXT) lost.add("a long text was cut");
	return cut(text, MAX_TEXT);
};

const optionOf = (option, lost) => {
	const label = textOf(option?.label, lost);
	const description = textOf(option?.description, lost);
	if (option?.preview !== undefined) lost.add("a preview was left out");
	return { label, description };
};

/** The questions as the list keeps them, what AskUserQuestion needs to ask them again,
    and what was `lost` of them. */
const keptQuestions = (given) => {
	const lost = new Set();
	const questions = listOf(given).map((question) => ({
		question: textOf(question?.question, lost),
		header: textOf(question?.header, lost),
		multiSelect: question?.multiSelect === true,
		options: listOf(question?.options).map((one) => optionOf(one, lost)),
	}));
	return { questions, lost: [...lost] };
};

/** The line for the hook event `input` of AskUserQuestion; `unsure` says what of the
    question it does not keep. */
export const questionLine = (input) => {
	const start = startOf(input);
	const { questions, lost } = keptQuestions(input.tool_input?.questions);
	return {
		...start,
		place: start.folder,
		...headAt(start.folder),
		unsure: lost.length === 0 ? null : `not kept whole: ${lost.join(", ")}`,
		kind: QUESTION,
		command: JSON.stringify({ questions }),
	};
};
