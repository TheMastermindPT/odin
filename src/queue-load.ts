// queue-load.ts: `odin queue` (queue-command.ts) looks at the computer before a command
// that has its turn starts, and waits while there is too little free memory or processor
// (machine-load.ts): a heavy command beside another heavy program can make a computer
// stand still.
//
// The limits, from a measurement on a computer with 12 cores and 32 GB: with several
// sessions at work and a test run with 4 workers going on, 24 to 91% of the processor was
// in use (50 to 70% in most samples) and 9 GB or more was free. So
//   memory     3 GB must be free, or an eighth of the memory of a smaller computer: room
//              for the test workers and for the developer's next program;
//   processor  at most 90% may be in use: a healthy run beside this one seldom takes more,
//              and then only for moments.
// They belong to the computer, not to a repository, so no `.odin/config.json` sets them:
// ODIN_QUEUE_FREE_GB and ODIN_QUEUE_MAX_CPU do, with 0 and 100 for no limit.
//
// The processor decides only whether a call waits, never how many workers it gets. While
// another queued command is at work, only the memory is looked at: the slots are there to
// run both. So a short run (`--short`) beside a suite, which fills the processor by design,
// waits for memory alone, and so does a suite beside a short run. The short runs count the
// time they waited for room apart from the others.
//
// It never waits for ever. After PATIENCE_MS the command starts, in a run of odin with few
// workers (run-load.ts), else as it was given: ten minutes outlast a build or another
// project's tests, and what is still there then, such as a game, stays for hours. The
// calls of a line wait that long once, together (queue-shortage.ts). --max-wait may end
// the wait before that. What cannot be measured never blocks.
//
// Importable: limitsIn, lookFor, waitForComputer, waitInSlot, minutes, Limits.

import { totalmem } from "node:os";
import { UsageError } from "./contract.ts";
import { type Look, lookAt } from "./machine-load.ts";
import { type Seen, Shortage } from "./queue-shortage.ts";
import { laneOf, runsBeside, showLife, type TurnPath } from "./queue-slots.ts";
import { FEW_WORKERS } from "./run-load.ts";

const GB = 1024 ** 3;
const NEEDED_GB = 3;
const NEEDED_SHARE = 1 / 8;
const MOST_PERCENT = 90;

const LOOK_MS = 5_000;
const SAY_MS = 60_000;
const PATIENCE_MS = 10 * 60_000;

/** The bytes that must be free, and the share of the processor that may be in use. */
export type Limits = { readonly free: number; readonly busy: number };

/** A variable that changes a limit: its form, and that form in words. */
type Setting = {
	readonly name: string;
	readonly form: RegExp;
	readonly takes: string;
};
const FREE_GB: Setting = {
	name: "ODIN_QUEUE_FREE_GB",
	form: /^\d+(\.\d+)?$/,
	takes: "a number of GB, 0 or more",
};
const MAX_CPU: Setting = {
	name: "ODIN_QUEUE_MAX_CPU",
	form: /^([1-9]\d?|100)$/,
	takes: "a whole number from 1 to 100",
};

/** The number that a variable holds; null when it is not set. */
const numberIn = (
	env: NodeJS.ProcessEnv,
	{ name, form, takes }: Setting,
): number | null => {
	const text = env[name];
	if (!text) return null;
	if (form.test(text)) return Number(text);
	throw new UsageError(`${name} takes ${takes}: ${text}`);
};

/** The limits of a computer with `total` bytes of memory. */
export const limitsIn = (
	env: NodeJS.ProcessEnv,
	total: number = totalmem(),
): Limits => {
	const free = numberIn(env, FREE_GB);
	const percent = numberIn(env, MAX_CPU);
	return {
		free:
			free === null
				? Math.min(NEEDED_GB * GB, total * NEEDED_SHARE)
				: free * GB,
		busy: (percent ?? MOST_PERCENT) / 100,
	};
};

/** A look at what `limits` ask for; what they do not ask for is not measured, and neither
    is the processor while `isBeside` says that another queued command is at work. */
export const lookFor =
	(
		limits: Limits,
		sleep: (ms: number) => void,
		isBeside: () => boolean,
	): (() => Look) =>
	() =>
		lookAt({
			limits,
			sleep,
			...(limits.free === 0 ? { memory: () => null } : {}),
			...(limits.busy === 1 || isBeside() ? { time: () => null } : {}),
		});

/** `1.2 GB`, rounded by `round`. */
const gb = (bytes: number, round: (n: number) => number): string =>
	`${round((bytes / GB) * 10) / 10} GB`;

/** Which of the two is short in a look. */
const seenIn = ({ free, busy }: Look, limits: Limits): Seen => ({
	memory: free === null ? null : free < limits.free,
	processor: busy === null ? null : busy > limits.busy,
});

/** What there is too little of; null when there is enough, or nobody can tell. */
const shortOf = ({ free, busy }: Look, limits: Limits): string | null => {
	const short = seenIn({ free, busy }, limits);
	const memory = `memory: ${gb(free ?? 0, Math.floor)} free, ${gb(limits.free, Math.ceil)} needed`;
	const processor = `the processor: ${Math.ceil((busy ?? 0) * 100)}% in use, at most ${Math.round(limits.busy * 100)}% wanted`;
	const all = [
		...(short.memory ? [memory] : []),
		...(short.processor ? [processor] : []),
	];
	return all.length === 0 ? null : all.join("; and for ");
};

/** `12 min`. */
export const minutes = (ms: number): string =>
	ms < 60_000 ? "less than a minute" : `${Math.floor(ms / 60_000)} min`;

/** How the wait ended: there is room; the patience ran out, so that a command of odin's
    starts with few workers; or --max-wait passed. */
type Room =
	| { readonly kind: "ready" }
	| { readonly kind: "small" }
	| { readonly kind: "gave-up"; readonly why: string };

/** What a call wants. */
type Wants = {
	readonly limits: Limits;
	/** When the call began to wait for its turn, from where `maxWait` counts. */
	readonly since: number;
	readonly maxWait: number;
};

type Clock = {
	readonly now: () => number;
	readonly sleep: (ms: number) => void;
	readonly say: (line: string) => void;
};

type Waiting = Wants &
	Clock & {
		readonly look: () => Look;
		readonly shortage: Pick<Shortage, "see">;
		/** Whether the call comes from a session of `odin run`. */
		readonly isOfRun: boolean;
	};

/** How a command starts that had no room. */
const smallText = (isOfRun: boolean): string =>
	isOfRun
		? `it starts now with ${FEW_WORKERS} test workers at most, where odin can set them`
		: "it starts now";

/** Looks until there is room, saying once a minute what is missing. */
export const waitForComputer = (at: Waiting): Room => {
	const start = at.now();
	let saidAt: number | null = null;
	for (;;) {
		const seen = at.look();
		const why = shortOf(seen, at.limits);
		const now = at.now();
		// The calls before this one may have waited for the same shortage.
		const before = at.shortage.see(seenIn(seen, at.limits));
		if (why === null) {
			if (saidAt !== null) at.say(`started after ${minutes(now - start)}`);
			return { kind: "ready" };
		}
		const waited = Math.max(before, now - start);
		if (waited >= PATIENCE_MS) {
			at.say(`waited ${minutes(waited)} for ${why}; ${smallText(at.isOfRun)}`);
			return { kind: "small" };
		}
		if (saidAt === null || now - saidAt >= SAY_MS) {
			at.say(`waiting for ${why}`);
			saidAt = now;
		}
		const left = at.maxWait - (now - at.since);
		if (left <= 0) return { kind: "gave-up", why };
		at.sleep(Math.min(LOOK_MS, left, PATIENCE_MS - waited));
	}
};

/** Waits for room in the turn `held` of the queue in `root`, for a call with the
    environment `env` that got in line at `joined` (ms since 1970). */
export const waitInSlot = (
	{
		root,
		held,
		env,
	}: {
		readonly root: string;
		readonly held: TurnPath;
		readonly env: NodeJS.ProcessEnv;
	},
	{ joined, ...wants }: Wants & { readonly joined: number },
	clock: Clock,
): Room => {
	const look = lookFor(wants.limits, clock.sleep, () => runsBeside(root, held));
	return waitForComputer({
		...wants,
		...clock,
		shortage: new Shortage(laneOf(held), joined),
		isOfRun: env.ODIN_RUN === "1",
		look: () => {
			// A silent holder could lose its slot (queue-slots.ts).
			showLife(held);
			return look();
		},
	});
};
