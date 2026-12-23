// night-list.ts: the list of `odin night list` in plain words. Each postponed action is
// looked at again in the folder it acts in, read-only: a branch that has moved, that no
// longer holds the commit or that is gone gets a note, and so does an action that cannot
// be checked. A line that cannot be read is shown as such, never left out.
//
// Importable: NightItem, ITEM_SCHEMA, nightItems, listText.

import { existsSync } from "node:fs";
import {
	clockOf,
	type PostponedAction,
	postponed,
} from "../skills/_shared/night.mjs";
import { schema } from "./contract.ts";
import { oneLine } from "./decision-log.ts";
import { gitProblem } from "./git.ts";
import { readGit } from "./status-git.ts";

/** One line: the action with its `note` (null when nothing changed), or `problem`. */
export type NightItem = {
	readonly n: number;
	readonly action: PostponedAction | null;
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
			kind: TEXT,
			command: TEXT,
		}),
		schema.null(),
	),
	note: TEXT_OR_NULL,
	problem: TEXT_OR_NULL,
});

const SHA_SHOWN = 7;
const COMMAND_SHOWN = 300;

/** What changed on `branch` since `commit`, as git tells it in `place`. */
const branchNote = (
	place: string,
	branch: string,
	commit: string | null,
): string | null => {
	const ref = `refs/heads/${branch}`;
	const tip = readGit(place, ["rev-parse", "--verify", "--quiet", ref]);
	if (tip.status === 1) return "the branch is gone";
	if (!tip.ok) return `not checked: ${gitProblem(tip)}`;
	const now = tip.stdout.trim();
	if (now === commit) return null;
	const at = `it is at ${now.slice(0, SHA_SHOWN)} now`;
	if (commit === null) return `the branch has moved since: ${at}`;
	const holds = readGit(place, ["merge-base", "--is-ancestor", commit, ref]);
	return holds.ok
		? `the branch has moved since: ${at}`
		: `the commit is no longer on the branch: ${at}`;
};

const noteOf = ({ place, branch, commit }: PostponedAction): string | null => {
	if (place === null)
		return "not checked: odin could not tell which folder the command acts in";
	if (!existsSync(place)) return "not checked: the folder is gone";
	return branch === null
		? "not checked: no branch could be read there"
		: branchNote(place, branch, commit);
};

/** The list of the repository whose git common dir is `common`; throws when it cannot be
    read. */
export const nightItems = (common: string): NightItem[] =>
	postponed(common).map(({ n, action, problem }) => ({
		n,
		action,
		note: action === null ? null : noteOf(action),
		problem,
	}));

const whenOf = (at: string): string => {
	const date = new Date(at);
	const day = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
		.map((part) => String(part).padStart(2, "0"))
		.join("-");
	return `${day} ${clockOf(date)}`;
};

const shownCommand = (command: string): string => {
	const line = oneLine(command);
	return line.length <= COMMAND_SHOWN
		? line
		: `${line.slice(0, COMMAND_SHOWN)}… (whole: odin night list --get data.items)`;
};

const branchText = ({ branch, commit }: PostponedAction): string =>
	`${branch ?? "none known"}${commit === null ? "" : ` at ${commit.slice(0, SHA_SHOWN)}`}`;

const itemLines = ({ n, action, note, problem }: NightItem): string[] => {
	if (action === null) return [`#${n}  cannot be read (${problem})`];
	const { folder, place } = action;
	const actsIn =
		place === null || place === folder ? [] : [`acts in: ${place}`];
	return [
		`#${n}  ${whenOf(action.at)}  ${oneLine(action.kind)}`,
		...[
			`folder: ${folder}`,
			...actsIn,
			`branch: ${branchText(action)}`,
			`command: ${shownCommand(action.command)}`,
			...(note === null ? [] : [`NOTE: ${note}`]),
		].map((line) => `    ${line}`),
	];
};

/** The whole list as a person reads it. */
export const listText = (items: readonly NightItem[]): string => {
	if (items.length === 0) return "Nothing is postponed.\n";
	const many =
		items.length === 1
			? "1 action waits for you."
			: `${items.length} actions wait for you.`;
	return [
		`${many} Nothing here runs by itself: do each one the normal way, and it asks you first.`,
		...items.flatMap((item) => ["", ...itemLines(item)]),
		"",
		"Take a line off the list with odin night list --clear <n>, or all of them with --clear all.",
		"",
	].join("\n");
};
