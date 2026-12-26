// queue-limit.ts: how long the command of an `odin queue` may run (`--time-limit <minutes>`,
// 0 for as long as it likes). By day it may run for ever unless the call says otherwise. At
// night a command that hangs would hold the line, and all that waits in it, until the
// morning: so in a session of `odin run`, and for the full suite that the run itself starts
// (run-suite.ts), it is NIGHT_MIN unless the call says otherwise. The wait for the turn is no
// part of it. A command that is ended so has no exit code, so it is on no record as a run.
//
// Importable: timeLimitOf, nightLimit.

import { join } from "node:path";
import { nightAround, nightHome } from "../skills/_shared/night.mjs";
import { isNightSession } from "../skills/_shared/night-own.mjs";
import { UsageError } from "./contract.ts";

const NIGHT_MIN = 120;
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
	const minutes = isNight ? NIGHT_MIN : Number(text ?? 0);
	return minutes === 0 ? null : Math.min(minutes * 60_000, LONGEST_MS);
};

/** The arguments that limit a command which `odin run` itself starts in `cwd`: none by
    day. */
export const nightLimit = (cwd: string): readonly string[] => {
	const { common } = nightHome(cwd);
	return common !== undefined && nightAround(common).on
		? ["--time-limit", String(NIGHT_MIN)]
		: [];
};
