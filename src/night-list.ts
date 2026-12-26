// night-list.ts: the list of `odin night list` in plain words, the actions first and the
// questions apart from them. Each postponed action is looked at again in the folder it acts
// in, read-only: a branch that has moved, that no longer holds the commit or that is gone
// gets a note, and so does an action that cannot be checked. A line that cannot be read is
// shown as such, never left out.
//
// Importable: NightItem, ITEM_SCHEMA, nightItems, listText.

import { existsSync } from "node:fs";
import {
	type PostponedAction,
	type PostponedLine,
	postponed,
	QUESTION,
} from "../skills/_shared/night.mjs";
import { clockOf, dayOf } from "../skills/_shared/night-times.mjs";
import { schema } from "./contract.ts";
import { oneLine } from "./decision-log.ts";
import { type GitRun, gitProblem } from "./git.ts";
import {
	QUESTIONS_SCHEMA,
	type Question,
	questionLines,
	questionsIn,
} from "./night-questions.ts";
import { inOrder } from "./question-size.ts";
import { readGit } from "./status-git.ts";

/** One line: the action with its `note` (null when nothing changed), or `problem`.
    `questions` only for a line that holds a question; its note says what was not kept. */
export type NightItem = {
	readonly n: number;
	readonly action: PostponedAction | null;
	readonly questions: readonly Question[] | null;
	readonly note: string | null;
	readonly problem: string | null;
};

const TEXT = schema.string();
const TEXT_OR_NULL = schema.oneOf(TEXT, schema.null());

export const ITEM_SCHEMA = schema.object({
	n: schema.integer(),
	action: schema.oneOf(
		schema.object({
			at: TEXT,
			folder: TEXT,
			place: TEXT_OR_NULL,
			branch: TEXT_OR_NULL,
			commit: TEXT_OR_NULL,
			unsure: TEXT_OR_NULL,
			kind: TEXT,
			command: TEXT,
		}),
		schema.null(),
	),
	questions: schema.oneOf(QUESTIONS_SCHEMA, schema.null()),
	note: TEXT_OR_NULL,
	problem: TEXT_OR_NULL,
});

const SHA_SHOWN = 7;
const COMMAND_SHOWN = 300;

type Reader = (cwd: string, args: readonly string[]) => GitRun;

/** readGit that asks each question once, however many lines share it. */
const askOnce = (): Reader => {
	const answers = new Map<string, GitRun>();
	return (cwd, args) => {
		const key = JSON.stringify([cwd, args]);
		const known = answers.get(key) ?? readGit(cwd, args);
		answers.set(key, known);
		return known;
	};
};

/** What an action found checked out in its folder. */
type Checkout = {
	readonly place: string;
	readonly branch: string;
	readonly commit: string | null;
};

/** What changed on `branch` since `commit`, as git tells it in `place`. */
const branchNote = (
	ask: Reader,
	{ place, branch, commit }: Checkout,
): string | null => {
	const ref = `refs/heads/${branch}`;
	const tip = ask(place, ["rev-parse", "--verify", "--quiet", ref]);
	if (tip.status === 1) return "the branch is gone";
	if (!tip.ok) return `not checked: ${gitProblem(tip)}`;
	const now = tip.stdout.trim();
	if (now === commit) return null;
	const at = `it is at ${now.slice(0, SHA_SHOWN)} now`;
	if (commit === null) return `the branch has moved since: ${at}`;
	const holds = ask(place, ["merge-base", "--is-ancestor", commit, ref]);
	return holds.ok
		? `the branch has moved since: ${at}`
		: `the commit is no longer on the branch: ${at}`;
};

const noteOf = (ask: Reader, action: PostponedAction): string | null => {
	const { place, branch, commit, unsure } = action;
	if (unsure !== null) return `not checked: ${unsure}`;
	if (place === null || branch === null)
		return "not checked: no branch could be read there";
	return existsSync(place)
		? branchNote(ask, { place, branch, commit })
		: "not checked: the folder is gone";
};

const itemOf = (ask: Reader, line: PostponedLine): NightItem => {
	const { n, action, problem } = line;
	const item = { n, action, questions: null, note: null, problem };
	if (action === null) return item;
	if (action.kind !== QUESTION) return { ...item, note: noteOf(ask, action) };
	const questions = questionsIn(action.command);
	return questions === null
		? { ...item, action: null, problem: "its question is damaged" }
		: { ...item, questions, note: action.unsure };
};

/** The list of the repository whose git common dir is `common`; throws when it cannot be
    read. */
export const nightItems = (common: string): NightItem[] => {
	const ask = askOnce();
	return postponed(common).map((line) => itemOf(ask, line));
};

/** `text` on one line, without the characters that reorder what is shown. */
const plain = (text: string): string => oneLine(inOrder(text));

const shownCommand = (command: string): string => {
	const line = plain(command);
	return line.length <= COMMAND_SHOWN
		? line
		: `${line.slice(0, COMMAND_SHOWN)}… (whole: odin night list --get data.items)`;
};

const branchText = ({ branch, commit }: PostponedAction): string =>
	`${branch ?? "none known"}${commit === null ? "" : ` at ${commit.slice(0, SHA_SHOWN)}`}`;

/** What stands under the first line of a question, or of an action. */
const bodyLines = (
	{ folder, place, command }: PostponedAction,
	{ questions }: NightItem,
): string[] =>
	questions === null
		? [
				...(place === null || place === folder ? [] : [`acts in: ${place}`]),
				`command: ${shownCommand(command)}`,
			]
		: questionLines(questions);

const itemLines = (item: NightItem): string[] => {
	const { n, action, note, problem } = item;
	if (action === null) return [`#${n}  cannot be read (${problem})`];
	const at = new Date(action.at);
	return [
		`#${n}  ${dayOf(at)} ${clockOf(at)}  ${plain(action.kind)}`,
		...[
			`folder: ${action.folder}`,
			`checked out: ${branchText(action)}`,
			...bodyLines(action, item),
			...(note === null ? [] : [`NOTE: ${note}`]),
		].map((line) => `    ${plain(line)}`),
	];
};

/** `items` under a heading that counts them; nothing when there are none. */
const sectionLines = (
	items: readonly NightItem[],
	what: string,
	then: string,
): string[] =>
	items.length === 0
		? []
		: [
				items.length === 1
					? `1 ${what} waits for you. ${then}`
					: `${items.length} ${what}s wait for you. ${then}`,
				...items.flatMap((item) => ["", ...itemLines(item)]),
				"",
			];

/** The whole list as a person reads it. */
export const listText = (items: readonly NightItem[]): string => {
	if (items.length === 0) return "Nothing is postponed.\n";
	const actions = items.filter(({ questions }) => questions === null);
	const questions = items.filter((item) => item.questions !== null);
	return [
		...sectionLines(
			actions,
			"action",
			"Nothing here runs by itself: do each one the normal way, and it asks you first.",
		),
		...sectionLines(
			questions,
			"question",
			"Nobody answered for you: give Claude the number, and it asks the question again.",
		),
		"Take a line off the list with odin night list --clear <n>, or all of them with --clear all.",
		"",
	].join("\n");
};
