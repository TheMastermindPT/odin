// night.ts: `odin night [on [--until <HH:MM>] | off | list [--clear <n>|all]]`. While the
// night is on, Odin's approval hook (hooks/_night-answer.mjs) denies what it would ask, so
// that no window waits for a developer who sleeps, and puts what leaves the computer on a
// list (skills/_shared/night.mjs). Without a word it says whether the night is on.
//
// It ends by itself: at `--until`, else at the next 08:00 of the computer's clock, and never
// more than 12 hours from now. A default further away is cut to that and says so; a given
// time further away is refused. It asks for no proof that a person called it: the night
// only makes the hook stricter, and `off` brings back the normal questions.
//
// `list` runs nothing. Exit 0; 1 when the state file or a line of the list cannot be read,
// which is named; 2 for a call that cannot run. Each call prints plain text; `--get` gives
// the data.
//
// Importable: nightCommand.

import { mkdirSync, rmSync } from "node:fs";
import {
	clockOf,
	MAX_NIGHT_MS,
	nightDir,
	nightHome,
	readNight,
	removePostponed,
	stateFile,
	stateText,
} from "../skills/_shared/night.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { gitTop } from "./git.ts";
import {
	ITEM_SCHEMA,
	listText,
	type NightItem,
	nightItems,
} from "./night-list.ts";
import { NIGHT_PROPERTIES, nightView } from "./night-view.ts";
import { replaceFile } from "./odin-dir.ts";

const USAGE =
	"odin night [on [--until <HH:MM>] | off | list [--clear <n>|all]]";
const MORNING = "08:00";
const CLOCK_TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** The next time the computer's clock shows `time`, after `now`. */
const nextAt = (time: string, now: Date): Date => {
	const [, hours, minutes] = CLOCK_TIME.exec(time) ?? [];
	if (hours === undefined || minutes === undefined)
		throw new UsageError(`--until needs a time like ${MORNING}, not ${time}`);
	const at = (days: number) =>
		new Date(
			now.getFullYear(),
			now.getMonth(),
			now.getDate() + days,
			Number(hours),
			Number(minutes),
		);
	return at(0) > now ? at(0) : at(1);
};

/** When a night that starts `now` ends, and whether the 12 hours cut it. */
const endOf = (until: string | undefined, now: Date) => {
	const end = nextAt(until ?? MORNING, now);
	const latest = new Date(now.getTime() + MAX_NIGHT_MS);
	if (end <= latest) return { end, isCut: false };
	if (until === undefined) return { end: latest, isCut: true };
	throw new UsageError(
		`${until} is more than 12 hours away: the latest end now is ${clockOf(latest)}`,
	);
};

/** The git common dir whose night the call is about, as the hook finds it. */
const homeOf = (cwd: string): string => {
	const { common, problem } = nightHome(gitTop(cwd));
	if (common === undefined) throw new Error(problem);
	return common;
};

type Said = {
	readonly summary: string;
	/** Printed after the summary. */
	readonly more: readonly string[];
	readonly exitCode?: 0 | 1;
};

const said = (
	common: string,
	{ summary, more, exitCode = 0 }: Said,
): CommandResult => ({
	status: "ok",
	exitCode,
	summary,
	data: nightView(common),
	text: `${[summary, ...more].join("\n")}\n`,
});

/** What is left on the list, in one line; none when it is empty. */
const waiting = (common: string): string[] => {
	const { postponed, list_problem } = nightView(common);
	if (list_problem !== null)
		return [`Its list cannot be read: ${list_problem}`];
	return postponed === 0 ? [] : [`Postponed: ${postponed} (odin night list)`];
};

const onUntil = (end: Date): string =>
	`The night is on until ${clockOf(end)}, for every worktree of this repository.`;

const LONGEST = `12 hours is the longest a night lasts, and ${MORNING} is further away.`;

const EXPLAINED = [
	"- What would leave this computer (a push, a pull request, a send to another model) is denied and put on a list for you: odin night list",
	"- Every other question of Odin's approval hook is denied too, with its reason, so that no window waits for you.",
	"- Commits on approved branches go on as before.",
	"- It is a help against an agent's mistakes, not a lock. End it earlier with odin night off",
	"The computer must not go to sleep: nothing goes on while it does.",
];

const turnOn = (cwd: string, until: string | undefined): CommandResult => {
	const now = new Date();
	const { end, isCut } = endOf(until, now);
	const common = homeOf(cwd);
	mkdirSync(nightDir(common), { recursive: true });
	replaceFile(stateFile(common), stateText(now, end));
	return said(common, {
		summary: onUntil(end),
		more: [...(isCut ? [LONGEST] : []), ...EXPLAINED],
	});
};

const turnOff = (cwd: string): CommandResult => {
	const common = homeOf(cwd);
	const { on, problem } = readNight(common);
	nightDir(common);
	rmSync(stateFile(common), { force: true });
	return said(common, {
		summary:
			!on && problem === null
				? "The night is off already."
				: "The night is off: Odin asks its normal questions again.",
		more: waiting(common),
	});
};

const show = (cwd: string): CommandResult => {
	const common = homeOf(cwd);
	const { until, problem } = readNight(common);
	const more = waiting(common);
	if (problem !== null)
		return said(common, {
			summary: `The night counts as off: ${problem}`,
			more: ["Repair it with odin night on or odin night off.", ...more],
			exitCode: 1,
		});
	const summary = until === null ? "The night is off." : onUntil(until);
	return said(common, { summary, more });
};

/** The lines `clear` names among `items`. */
const picked = (items: readonly NightItem[], clear: string) => {
	if (clear === "all") return items;
	if (!/^[1-9]\d*$/.test(clear))
		throw new UsageError(`--clear needs a number or all, not ${clear}`);
	const found = items.filter(({ n }) => n === Number(clear));
	if (found.length === 0) throw new Error(`no line #${clear} on the list`);
	return found;
};

const listed = (
	common: string,
	items: readonly NightItem[],
): CommandResult => ({
	status: "ok",
	exitCode: items.some(({ problem }) => problem !== null) ? 1 : 0,
	summary: `postponed: ${items.length}`,
	data: { ...nightView(common), items },
	text: listText(items),
});

const list = (cwd: string, clear: string | undefined): CommandResult => {
	const common = homeOf(cwd);
	const items = nightItems(common);
	if (clear === undefined) return listed(common, items);
	const gone = picked(items, clear);
	for (const { n } of gone) removePostponed(common, n);
	const names = gone.map(({ n }) => `#${n}`).join(", ");
	return said(common, {
		summary:
			names === ""
				? "The list is empty already."
				: `Taken off the list: ${names}.`,
		more: waiting(common),
	});
};

const OPTIONS = {
	until: { type: "string" },
	clear: { type: "string" },
} as const;

type Values = { readonly [K in keyof typeof OPTIONS]?: string | undefined };

/** Each word, the option it takes and what it does. */
const ACTIONS = {
	on: { takes: "until", run: (cwd, { until }) => turnOn(cwd, until) },
	off: { takes: null, run: turnOff },
	list: { takes: "clear", run: (cwd, { clear }) => list(cwd, clear) },
} as const satisfies {
	readonly [word: string]: {
		readonly takes: keyof Values | null;
		readonly run: (cwd: string, values: Values) => CommandResult;
	};
};

const isAction = (word: string): word is keyof typeof ACTIONS =>
	Object.hasOwn(ACTIONS, word);

const actionOf = (word: string | undefined) => {
	if (word === undefined) return { takes: null, run: show };
	if (!isAction(word)) throw new UsageError(`unknown word: ${word}`);
	return ACTIONS[word];
};

export const nightCommand: Command = {
	name: "night",
	summary:
		"While you sleep: deny what Odin's approval hook would ask, and put pushes, pull requests and the like on a list for the morning; ends by itself, after 12 hours at most.",
	usage: USAGE,
	judges: false,
	dataSchema: schema.object(
		{ ...NIGHT_PROPERTIES, items: schema.array(ITEM_SCHEMA) },
		Object.keys(NIGHT_PROPERTIES),
	),
	run: (args, { cwd }): CommandResult => {
		const { values, positionals } = parseCall(args, OPTIONS);
		if (positionals.length > 1) requirePositionals(positionals, 1, "a word");
		const { takes, run } = actionOf(positionals[0]);
		for (const name of ["until", "clear"] as const)
			if (values[name] !== undefined && name !== takes)
				throw new UsageError(`--${name} does not go with this call`);
		return run(cwd, values);
	},
};
