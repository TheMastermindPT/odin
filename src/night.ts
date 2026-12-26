// night.ts: `odin night [on [--from <HH:MM>] [--until <HH:MM>] [--cross] | later | told |
// off | list [--clear <n>|all] | took ... | choices]`. `took` and `choices` are the choices
// that sessions of `odin run` take at night without the developer (night-took.ts). While the night is on, nobody is there to answer: Odin's approval
// hook (hooks/_night-answer.mjs) denies what it would ask and puts what leaves the computer
// on a list (skills/_shared/night.mjs), and hooks/night-question.mjs does the same with the
// questions an agent asks. Claude Code's own permission prompts are not covered. Without a
// word it says whether the night is on.
//
// It starts now, or the next time the computer's clock shows `--from` (now, when that was
// up to 10 minutes ago), and ends by itself:
// at `--until`, else at the next 08:00, and never more than 12 hours after its start. A
// default further away is cut to that and says so; a given time further away is refused.
// It asks for no proof that a person called it: the night only makes the hooks stricter,
// and `off` brings back the normal questions.
//
// `later` is the answer "Later" to the offer of the night (hooks/offer-night.mjs), or what
// Claude runs when it is not sure that the developer is there. The first `on` of this person
// on this computer prints the introduction (night-intro.mjs), unless `told` reported that an
// offer showed it.
//
// `list` runs nothing. Exit 0; 1 when a file of the night cannot be read, which is named; 2
// for a call that cannot run. Each call prints plain text; `--get` gives the data.
//
// Importable: nightCommand.

import { mkdirSync, rmSync } from "node:fs";
import {
	clearFolder,
	nightAround,
	nightDir,
	nightHome,
	postponed,
	readNight,
	removePostponed,
	stateFile,
	stateText,
} from "../skills/_shared/night.mjs";
import {
	INTRO,
	introduceOnce,
	noteIntroduced,
} from "../skills/_shared/night-intro.mjs";
import {
	offerFile,
	offerLater,
	offerProblem,
} from "../skills/_shared/night-offer.mjs";
import {
	clockOf,
	dayOf,
	isClockTime,
	lastAt,
	latestEnd,
	MORNING,
	nextAt,
} from "../skills/_shared/night-times.mjs";
import { loadOdinConfig } from "../skills/_shared/odin-config.mjs";
import { parseCall, requirePositionals } from "./args.ts";
import {
	type Command,
	type CommandResult,
	schema,
	UsageError,
} from "./contract.ts";
import { gitTop } from "./git.ts";
import { ITEM_SCHEMA, listText, nightItems } from "./night-list.ts";
import { OUTLOOK_SCHEMA, outlookLines, outlookOf } from "./night-outlook.ts";
import { choicesText, TOOK_OPTIONS, tookChoice } from "./night-took.ts";
import { aroundText, NIGHT_PROPERTIES, nightView } from "./night-view.ts";
import { replaceFile } from "./odin-dir.ts";

const USAGE =
	"odin night | odin night on [--from <HH:MM>] [--until <HH:MM>] [--cross] | odin night later|told|off|choices | odin night list [--clear <n>|all] | odin night took --slice <id> --kind product|finding|procedure --what <text> --took <text> --instead <text>... --why <text> --undo <text>";

const OPTIONS = {
	from: { type: "string" },
	until: { type: "string" },
	clear: { type: "string" },
	cross: { type: "boolean" },
	...TOOK_OPTIONS,
} as const;

type OptionName = keyof typeof OPTIONS;
type Values = ReturnType<typeof parseCall<typeof OPTIONS>>["values"];

/** The repository whose night the call is about, by its git common dir, and the folder of
    the call. */
type Home = { readonly common: string; readonly cwd: string };

/** The home of the repository `cwd` is in, as the hooks find it. */
const homeOf = (cwd: string): Home => {
	const { common, problem } = nightHome(gitTop(cwd));
	if (common === undefined) throw new Error(problem);
	return { common, cwd };
};

/** The time that the option `name` gives. */
const timeOf = (name: OptionName, time: string): string => {
	if (isClockTime(time)) return time;
	throw new UsageError(`--${name} needs a time like ${MORNING}, not ${time}`);
};

/** How long after `--from` a call still means "now", in ms: 10 minutes and the rest of
    the last one, since the clock shows no seconds. */
const JUST_PAST_MS = 11 * 60 * 1000;

/** When a night asked for at `now` with `--from` starts: now when that minute is now or
    just past, else the next time the clock shows it. */
const startOf = (from: string, now: Date): Date => {
	const time = timeOf("from", from);
	const isNow = now.getTime() - lastAt(time, now).getTime() < JUST_PAST_MS;
	return isNow ? now : nextAt(time, now);
};

type Span = {
	readonly start: Date;
	readonly end: Date;
	/** Whether the 12 hours cut it. */
	readonly isCut: boolean;
};

/** When a night asked for at `now` starts and ends. */
const spanOf = ({ from, until }: Values, now: Date): Span => {
	const start = from === undefined ? now : startOf(from, now);
	const end = nextAt(timeOf("until", until ?? MORNING), start);
	const latest = latestEnd(start);
	if (end <= latest) return { start, end, isCut: false };
	if (until === undefined) return { start, end: latest, isCut: true };
	throw new UsageError(
		`${until} is more than 12 hours after the start: the latest end is ${clockOf(latest)}`,
	);
};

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

/** The day of `date` in words: "tomorrow" is said, so that a time that has passed today is
    not taken for tonight's. */
const dayText = (date: Date): string => {
	const today = new Date();
	const tomorrow = new Date(
		today.getFullYear(),
		today.getMonth(),
		today.getDate() + 1,
	);
	return dayOf(date) === dayOf(tomorrow)
		? `tomorrow, ${dayOf(date)},`
		: `on ${dayOf(date)}`;
};

/** The night as it is now, in one sentence. */
const stateOf = ({ common }: Home): string => {
	const { on, from, until } = readNight(common);
	if (from === null || until === null) return "The night is off.";
	const where = "for every worktree of this repository.";
	return on
		? `The night is on until ${clockOf(until)}, ${where}`
		: `The night starts at ${clockOf(from)} ${dayText(from)} and ends at ${clockOf(until)}, ${where}`;
};

const LONGEST = `12 hours is the longest a night lasts, and ${MORNING} is further away.`;

const CROSS_ON =
	"Sessions of odin run may send to the second model tonight, after the usual check for secrets.";
const CROSS_OFF =
	"No second model tonight: its reviews are left out and said to be. odin night on --cross allows it.";

const REMINDERS = [
	"- What it postpones, and the questions it keeps for you: odin night list. End it with odin night off",
	"- Still waiting for you: Claude Code's own permission prompts, and everything in a window whose folder is outside this repository and its submodules, or is the folder of a bare repository.",
	"The computer must not go to sleep: nothing goes on while it does.",
];

const introLines = (intro: readonly string[]): string[] =>
	intro.length === 0
		? []
		: [
				"What the night does, said once (odin night --help says it again). An agent that ran this tells it to the developer, in their language:",
				...intro.map((line) => `- ${line}`),
			];

/** A session of `odin run` works by the night that the developer set, so it changes none:
    it could else let itself send to a second model. */
const refuseSession = (): void => {
	if (process.env.ODIN_RUN === "1")
		throw new Error(
			"a session of odin run does not turn the night on or off: the developer does",
		);
};

const turnOn = (home: Home, values: Values): CommandResult => {
	refuseSession();
	const now = new Date();
	const { start, end, isCut } = spanOf(values, now);
	if (values.from !== undefined && readNight(home.common).on)
		throw new Error(
			"the night is on already: end it with odin night off before you plan another",
		);
	mkdirSync(nightDir(home.common), { recursive: true });
	clearFolder(stateFile(home.common));
	const cross = values.cross === true;
	replaceFile(stateFile(home.common), stateText(start, end, { cross }));
	const { outlook, lines } = tonight(home, start);
	const result: object = said(home, {
		summary: stateOf(home),
		more: [
			...lines,
			...(isCut ? [LONGEST] : []),
			cross ? CROSS_ON : CROSS_OFF,
			...introLines(introduceOnce(process.env, home.cwd)),
			...REMINDERS,
		],
	});
	const data = { ...nightView(home.common), outlook };
	return { ...result, data } as CommandResult;
};

/** What the night will move (night-outlook.ts). The night is on by then, so what cannot be
    told is a line, never a failure of the call. */
const tonight = ({ cwd }: Home, start: Date) => {
	try {
		const outlook = outlookOf(gitTop(cwd), process.env, start);
		return { outlook, lines: outlookLines(outlook) };
	} catch (error) {
		const why = error instanceof Error ? error.message : String(error);
		return {
			outlook: [],
			lines: [`What moves tonight cannot be told: ${why}`],
		};
	}
};

/** Removes `file`, or an empty folder in its place. */
const removeFile = (file: string): void => {
	clearFolder(file);
	rmSync(file, { force: true });
};

const turnOff = (home: Home): CommandResult => {
	refuseSession();
	const { until, problem } = readNight(home.common);
	nightDir(home.common);
	removeFile(stateFile(home.common));
	if (offerProblem(home.common) !== null) removeFile(offerFile(home.common));
	return said(home, {
		summary:
			until === null && problem === null
				? "The night is off already."
				: "The night is off: Odin asks its normal questions again.",
		more: waiting(home),
	});
};

const askLater = (home: Home): CommandResult => {
	const { again } = offerLater(home.common, new Date());
	return said(home, {
		summary:
			again === null
				? `The evening ends at ${MORNING}, before an hour is over: the night is offered again the next evening.`
				: `The night is offered again with the first message after ${clockOf(again)}.`,
		more: [],
	});
};

/** Claude reports that an offer showed this person the introduction. */
const noteTold = (home: Home): CommandResult => {
	const problem = noteIntroduced(process.env, home.cwd);
	return said(home, {
		summary:
			problem === null
				? "Noted: this person has been told what the night does."
				: `Not noted: ${problem}. The introduction comes again with the next offer.`,
		more: [],
		exitCode: problem === null ? 0 : 1,
	});
};

/** Why the night is not offered although it may be wanted, or null: a config or an offer
    that cannot be read. */
const unofferedWhy = ({ common, cwd }: Home): string | null => {
	try {
		loadOdinConfig(gitTop(cwd));
	} catch (error) {
		return error instanceof Error ? error.message : String(error);
	}
	const problem = offerProblem(common);
	return problem === null ? null : `${problem}. Repair it with odin night off`;
};

/** What to say of a state file that cannot be used, and what to do about it. */
const unusable = (problem: string): string[] => [
	`The night counts as off: ${problem}`,
	"Repair it with odin night on or odin night off.",
];

const show = (home: Home): CommandResult => {
	const { problem } = readNight(home.common);
	const why = unofferedWhy(home);
	const [summary = "", ...repair] =
		problem === null ? [stateOf(home)] : unusable(problem);
	const unoffered = why === null ? [] : [`The night is not offered: ${why}`];
	return said(home, {
		summary,
		more: [
			...repair,
			...aroundText(nightView(home.common)),
			...unoffered,
			...waiting(home),
		],
		exitCode: problem === null && why === null ? 0 : 1,
	});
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
	const first = [
		...(problem === null ? [] : unusable(problem)),
		...aroundText(night),
	];
	const warning = first.length === 0 ? "" : `${first.join("\n")}\n\n`;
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

/** A session says what it chose without the developer (night-took.ts): also after the end
    of the night when its turn began in it (run-host.ts), or that choice would be lost. */
const took = (home: Home, values: Values): CommandResult => {
	const isOn =
		nightAround(home.common).on || process.env.ODIN_RUN_NIGHT === "1";
	if (!isOn)
		throw new Error(
			"the night is off, so the developer decides: ask them, and record nothing here",
		);
	const { n, slice } = tookChoice(home.common, home.cwd, values);
	return said(home, {
		summary: `Choice #${n} is kept: the developer reads it in the question about ${slice}. It is no approval and no acceptance.`,
		more: [],
	});
};

const choices = (home: Home): CommandResult => {
	const { lines, isWhole } = choicesText(home.common);
	return said(home, {
		summary: `Choices taken in the night without the developer: ${lines.length}.`,
		more: lines,
		exitCode: isWhole ? 0 : 1,
	});
};

type Action = {
	/** The options that go with it. */
	readonly takes: readonly OptionName[];
	readonly run: (home: Home, values: Values) => CommandResult;
};

const SHOW: Action = { takes: [], run: show };

const ACTIONS: ReadonlyMap<string, Action> = new Map([
	["on", { takes: ["from", "until", "cross"], run: turnOn }],
	["later", { takes: [], run: askLater }],
	["told", { takes: [], run: noteTold }],
	["off", { takes: [], run: turnOff }],
	["list", { takes: ["clear"], run: list }],
	["took", { takes: Object.keys(TOOK_OPTIONS) as OptionName[], run: took }],
	["choices", { takes: [], run: choices }],
]);

const actionOf = (word: string | undefined): Action => {
	const action = word === undefined ? SHOW : ACTIONS.get(word);
	if (action === undefined) throw new UsageError(`unknown word: ${word}`);
	return action;
};

export const nightCommand: Command = {
	name: "night",
	summary:
		"While you sleep: deny what Odin's approval hook and an agent would ask, and keep pushes, pull requests and questions on a list for the morning; ends by itself, after 12 hours at most.",
	usage: USAGE,
	details: INTRO,
	judges: false,
	dataSchema: schema.object(
		{
			...NIGHT_PROPERTIES,
			items: schema.array(ITEM_SCHEMA),
			/** Of `on`: what will move, and what not (night-outlook.ts). */
			outlook: OUTLOOK_SCHEMA,
		},
		Object.keys(NIGHT_PROPERTIES),
	),
	run: (args, { cwd }): CommandResult => {
		const { values, positionals } = parseCall(args, OPTIONS);
		if (positionals.length > 1) requirePositionals(positionals, 1, "a word");
		const { takes, run } = actionOf(positionals[0]);
		for (const name of Object.keys(OPTIONS) as OptionName[])
			if (values[name] !== undefined && !takes.includes(name))
				throw new UsageError(`--${name} does not go with this call`);
		return run(homeOf(cwd), values);
	},
};
