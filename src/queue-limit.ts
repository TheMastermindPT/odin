// queue-limit.ts: how long the command of an `odin queue` may run (`--time-limit <minutes>`,
// 0 for as long as it likes). By day it may run for ever unless the call says otherwise. At
// night a command that hangs would hold the line, and all that waits in it, until the
// morning: so in a session of `odin run`, and for the full suite that the run itself starts
// (run-suite.ts), it is `night.command_minutes` of `.odin/config.json` unless the call says
// otherwise. The wait for the turn is no
// part of it. A command that is ended so has no exit code, so it is on no record as a run.
//
// A short run (`--short`) passes the heavy ones in the line, so it always has a limit, by
// day and at night: SHORT_MIN, or less when the call says so. That keeps the word honest.
//
// Importable: timeLimitOf, shortLimitOf, nightLimit.

import { join } from "node:path";
import {
	mainCheckoutOf,
	repoRootOf,
} from "../skills/_shared/main-checkout.mjs";
import { nightAround, nightHome } from "../skills/_shared/night.mjs";
import { isNightSession } from "../skills/_shared/night-own.mjs";
import {
	loadOdinConfig,
	OdinConfigError,
} from "../skills/_shared/odin-config.mjs";
import { UsageError } from "./contract.ts";

/** `night.command_minutes` of the repository `cwd` is in; the default outside of one. */
const nightMinutes = (cwd: string): number => {
	const root = repoRootOf(cwd) ?? cwd;
	try {
		return loadOdinConfig(mainCheckoutOf(root) ?? root).night.command_minutes;
	} catch (error) {
		if (error instanceof OdinConfigError) throw new UsageError(error.message);
		throw error;
	}
};

/** The longest a timer of Node can be: a longer one ends at once. */
const LONGEST_MS = 2 ** 31 - 1;

/** The limit of a call in `cwd` with `--time-limit <text>` (ms); null for none. */
export const timeLimitOf = (
	text: string | undefined,
	cwd: string,
): number | null => {
	if (text !== undefined && !/^\d+(\.\d+)?$/.test(text))
		throw new UsageError(`--time-limit takes a number of minutes: ${text}`);
	const isNight =
		text === undefined && isNightSession(join(cwd, "command"), cwd);
	const minutes = isNight ? nightMinutes(cwd) : Number(text ?? 0);
	return minutes === 0 ? null : Math.min(minutes * 60_000, LONGEST_MS);
};

/** The most minutes a short run may take. */
const SHORT_MIN = 2;

/** The limit of a `--short` call in `cwd` with `--time-limit <text>` (ms). */
export const shortLimitOf = (text: string | undefined, cwd: string): number => {
	const limit = timeLimitOf(text ?? String(SHORT_MIN), cwd);
	if (limit === null || limit > SHORT_MIN * 60_000)
		throw new UsageError(
			`--short allows ${SHORT_MIN} minutes at most, so --time-limit can only lower that: ${text}. Leave out --short for a longer run`,
		);
	return limit;
};

/** The arguments that limit a command which `odin run` itself starts in `cwd`: none by
    day. */
export const nightLimit = (cwd: string): readonly string[] => {
	const { common } = nightHome(cwd);
	return common !== undefined && nightAround(common).on
		? ["--time-limit", String(nightMinutes(cwd))]
		: [];
};
