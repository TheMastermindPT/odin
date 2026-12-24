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
// It never waits for ever. After PATIENCE_MS the command starts with few workers
// (run-load.ts): ten minutes outlast a build or another project's tests, and what is
// still there then, such as a game, stays for hours. --max-wait may end the wait before
// that. What cannot be measured never blocks.
//
// Importable: limitsIn, lookFor, waitForComputer, mostWorkers, minutes, Limits.

import { availableParallelism, totalmem } from "node:os";
import { UsageError } from "./contract.ts";
import { type Look, lookAt } from "./machine-load.ts";
import { FEW_WORKERS, KEPT } from "./run-load.ts";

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

/** A look at what `limits` ask for; what they do not ask for is not measured. */
export const lookFor =
	({ free, busy }: Limits, sleep: (ms: number) => void) =>
	(): Look =>
		lookAt({
			sleep,
			...(free === 0 ? { memory: () => null } : {}),
			...(busy === 1 ? { cpus: () => [] } : {}),
		});

/** `1.2 GB`, rounded by `round`. */
const gb = (bytes: number, round: (n: number) => number): string =>
	`${round((bytes / GB) * 10) / 10} GB`;

/** What there is too little of; null when there is enough, or nobody can tell. */
const shortOf = (seen: Look, limits: Limits): string | null => {
	const { free, busy } = seen;
	const memory =
		free !== null && free < limits.free
			? [
					`memory: ${gb(free, Math.floor)} free, ${gb(limits.free, Math.ceil)} needed`,
				]
			: [];
	const processor =
		busy !== null && busy > limits.busy
			? [
					`the processor: ${Math.ceil(busy * 100)}% in use, at most ${Math.round(limits.busy * 100)}% wanted`,
				]
			: [];
	const all = [...memory, ...processor];
	return all.length === 0 ? null : all.join("; and for ");
};

/** `12 min`. */
export const minutes = (ms: number): string =>
	ms < 60_000 ? "less than a minute" : `${Math.floor(ms / 60_000)} min`;

/** How the wait ended: there is room, with the share of the processor in use; the command
    starts with few workers; or --max-wait passed. */
type Room =
	| { readonly kind: "ready"; readonly busy: number | null }
	| { readonly kind: "small" }
	| { readonly kind: "gave-up"; readonly why: string };

/** The most workers for a command that starts now. The cores that other programs use are
    taken off instead of the developer's own, when they are more. Null when they are not,
    or nobody can tell: then nothing gets smaller. */
export const mostWorkers = (
	room: Exclude<Room, { kind: "gave-up" }>,
	cores: number = availableParallelism(),
): number | null => {
	if (room.kind === "small") return FEW_WORKERS;
	const used = Math.round((room.busy ?? 0) * cores);
	return used <= KEPT ? null : Math.max(FEW_WORKERS, cores - used);
};

type Waiting = {
	readonly limits: Limits;
	/** When the call began to wait for its turn, from where `maxWait` counts. */
	readonly since: number;
	readonly maxWait: number;
	readonly look: () => Look;
	readonly now: () => number;
	readonly sleep: (ms: number) => void;
	readonly say: (line: string) => void;
};

/** Looks until there is room, saying once a minute what is missing. */
export const waitForComputer = (at: Waiting): Room => {
	const start = at.now();
	let saidAt: number | null = null;
	for (;;) {
		const seen = at.look();
		const why = shortOf(seen, at.limits);
		const now = at.now();
		const waited = now - start;
		if (why === null) {
			if (saidAt !== null) at.say(`started after ${minutes(waited)}`);
			return { kind: "ready", busy: seen.busy };
		}
		if (saidAt === null || now - saidAt >= SAY_MS) {
			at.say(`waiting for ${why}`);
			saidAt = now;
		}
		const left = at.maxWait - (now - at.since);
		if (left <= 0) return { kind: "gave-up", why };
		if (waited >= PATIENCE_MS) {
			at.say(
				`waited ${minutes(waited)} for ${why}; it starts now with ${FEW_WORKERS} test workers at most, where odin can set them`,
			);
			return { kind: "small" };
		}
		at.sleep(Math.min(LOOK_MS, left, PATIENCE_MS - waited));
	}
};
