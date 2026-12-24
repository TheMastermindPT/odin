// night.ts: `odin night [on [--until <HH:MM>] | off | list [--clear <n>|all]]`. While the
// night is on, Odin's approval hook (hooks/_night-answer.mjs) denies what it would ask a
// developer who sleeps, and puts what leaves the computer on a list
// (skills/_shared/night.mjs). Without a word it says whether the night is on. It covers
// the questions of that hook, not Claude Code's own prompts nor an agent's questions.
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
	postponed,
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
import { ITEM_SCHEMA, listText, nightItems } from "./night-list.ts";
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

/** The repository whose night the call is about, by its git common dir. */
type Home = { readonly common: string };

/** The home of the repository `cwd` is in, as the hook finds it. */
const homeOf = (cwd: string): Home => {
	const { common, problem } = nightHome(gitTop(cwd));
	if (common === undefined) throw new Error(problem);
	return { common };
};

const OPTIONS = {
	until: { type: "string" },
	clear: { type: "string" },
} as const;

type Values = { readonly [K in keyof typeof OPTIONS]?: string | undefined };

type Said = {
	readonly summary: string;
	/** Printed after the summary. */
	readonly more: readonly string[];
	readonly exitCode?: 0 | 1;
};

const said = (
	{ common }: Home,
	{ summary, more, exitCode = 0 }: Said,
): CommandResult => ({
	status: "ok",
	exitCode,
	summary,
	data: nightView(common),
	text: `${[summary, ...more].join("\n")}\n`,
});

/** What is left on the list, in one line; none when it is empty. */
const waiting = ({ common }: Home): string[] => {
	const { postponed: count, list_problem } = nightView(common);
	if (list_problem !== null)
		return [`Its list cannot be read: ${list_problem}`];
	return count === 0 ? [] : [`Postponed: ${count} (odin night list)`];
};

const onUntil = (end: Date): string =>
	`The night is on until ${clockOf(end)}, for every worktree of this repository.`;

const LONGEST = `12 hours is the longest a night lasts, and ${MORNING} is further away.`;

const EXPLAINED = [
	"- What would leave this computer (a push, a pull request, a send to another model) is denied and put on a list for you: odin night list",
	"- Every other question of Odin's approval hook is denied too, with its reason.",
	"- Commits on approved branches go on as before.",
	"- Still waiting for you: Claude Code's own permission prompts, questions an agent asks you, and Odin's questions in a window whose folder is outside this repository and its submodules, or is the folder of a bare repository.",
	"- It is a help against an agent's mistakes, not a lock. End it earlier with odin night off",
	"The computer must not go to sleep: nothing goes on while it does.",
];

const turnOn = (home: Home, { until }: Values): CommandResult => {
	const now = new Date();
	const { end, isCut } = endOf(until, now);
	mkdirSync(nightDir(home.common), { recursive: true });
	replaceFile(stateFile(home.common), stateText(now, end));
	return said(home, {
		summary: onUntil(end),
		more: [...(isCut ? [LONGEST] : []), ...EXPLAINED],
	});
};

const turnOff = (home: Home): CommandResult => {
	const { on, problem } = readNight(home.common);
	nightDir(home.common);
	rmSync(stateFile(home.common), { force: true });
	return said(home, {
		summary:
			!on && problem === null
				? "The night is off already."
				: "The night is off: Odin asks its normal questions again.",
		more: waiting(home),
	});
};

/** What to say of a state file that cannot be used, and what to do about it. */
const unusable = (problem: string) =>
	[
		`The night counts as off: ${problem}`,
		"Repair it with odin night on or odin night off.",
	] as const;

const show = (home: Home): CommandResult => {
	const { until, problem } = readNight(home.common);
	const more = waiting(home);
	if (problem !== null) {
		const [summary, repair] = unusable(problem);
		return said(home, { summary, more: [repair, ...more], exitCode: 1 });
	}
	const summary = until === null ? "The night is off." : onUntil(until);
	return said(home, { summary, more });
};

/** The numbers `clear` names among those on the list. */
const picked = ({ common }: Home, clear: string): number[] => {
	const numbers = postponed(common).map(({ n }) => n);
	if (clear === "all") return numbers;
	if (!/^[1-9]\d*$/.test(clear))
		throw new UsageError(`--clear needs a number or all, not ${clear}`);
	if (!numbers.includes(Number(clear)))
		throw new Error(`no line #${clear} on the list`);
	return [Number(clear)];
};

const listed = ({ common }: Home): CommandResult => {
	const items = nightItems(common);
	const night = nightView(common);
	const { problem } = night;
	const isUnread = problem !== null || items.some((item) => item.problem);
	const warning = problem === null ? "" : `${unusable(problem).join("\n")}\n\n`;
	return {
		status: "ok",
		exitCode: isUnread ? 1 : 0,
		summary: `postponed: ${items.length}`,
		data: { ...night, items },
		text: `${warning}${listText(items)}`,
	};
};

const list = (home: Home, { clear }: Values): CommandResult => {
	if (clear === undefined) return listed(home);
	const gone = picked(home, clear);
	removePostponed(home.common, gone);
	const names = gone.map((n) => `#${n}`).join(", ");
	return said(home, {
		summary:
			names === ""
				? "The list is empty already."
				: `Taken off the list: ${names}.`,
		more: waiting(home),
	});
};

/** Each word, the option it takes and what it does. */
const ACTIONS = {
	on: { takes: "until", run: turnOn },
	off: { takes: null, run: turnOff },
	list: { takes: "clear", run: list },
} as const satisfies {
	readonly [word: string]: {
		readonly takes: keyof Values | null;
		readonly run: (home: Home, values: Values) => CommandResult;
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
		return run(homeOf(cwd), values);
	},
};
