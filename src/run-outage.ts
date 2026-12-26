// run-outage.ts: tells a session that broke off for want of a connection, or of a server
// that answers, from one that failed for a reason of its own. The first kind goes away by
// itself, so a night tries again until it ends, with longer waits (run-shift.ts); the other
// would only fail again. What counts is what Claude Code printed, which run-watch.ts puts in
// the reason: an API error with a number of the server's side, or the words of a connection
// that failed. An error that names the request or the account is none of these.
//
// Importable: isOutage, outageWait.

const MIN_MS = 60_000;
const STEP_MS = 10 * MIN_MS;
const LONGEST_MS = 30 * MIN_MS;

/** 408, 429 and all of 5xx, as Claude Code prints them. */
const SERVER = /\bAPI Error:? *\(?(?:408|429|5\d\d)\b/i;
const CONNECTION =
	/\b(?:connection (?:error|refused|reset|closed|timed out)|request timed out|fetch failed|socket hang up|network error|overloaded(?:_error)?|unable to connect|ECONN(?:RESET|REFUSED|ABORTED)|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b/i;

/** Whether the session that ended with `why` may go on once the connection is back. */
export const isOutage = (why: string): boolean =>
	SERVER.test(why) || CONNECTION.test(why);

/** How long the night waits after the nth such end in a row (ms). */
export const outageWait = (n: number): number =>
	Math.min(n * STEP_MS, LONGEST_MS);
