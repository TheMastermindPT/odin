// run-outage.ts: tells a session that broke off for want of a connection, or of a server
// that answers, from one that failed for a reason of its own. The first kind goes away by
// itself, so a night tries again until it ends, with longer waits (run-shift.ts); the other
// would only fail again.
//   known   Claude Code says so in fields of its events: the HTTP status in its result
//           (`api_error_status`), or the kind of error that it marks its own message with.
//           Any other status or kind is no outage, whatever the words are;
//   words   it says neither, as for a connection that failed ("unknown"), and its own words
//           are those of one. Words may deceive, so such a session is tried as often as any
//           other once another session ended well meanwhile (endedWellSince).
// The words of the model are never looked at: "ECONNREFUSED" there is a test of the project.
//
// Importable: outageOf, outageWait, endedWellSince, Outage, Failure.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { linesIn } from "./night-commits.ts";
import type { AbsPath } from "./packet-types.ts";

const MIN_MS = 60_000;
const STEP_MS = 10 * MIN_MS;
const LONGEST_MS = 30 * MIN_MS;

/** 408, 429 and all of 5xx, as Claude Code prints them. */
const SERVER = /\bAPI Error:? *\(?(?:408|429|5\d\d)\b/i;
const CONNECTION =
	/\b(?:connection (?:error|refused|reset|closed|timed out)|request timed out|fetch failed|socket hang up|network error|overloaded(?:_error)?|unable to connect|ECONN(?:RESET|REFUSED|ABORTED)|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|ENETUNREACH|EHOSTUNREACH)\b/i;

const KINDS: ReadonlySet<string> = new Set([
	"server_error",
	"overloaded",
	"rate_limit",
]);

export type Outage = "known" | "words" | null;

/** What Claude Code said of the failure of a turn. */
export type Failure = {
	/** The HTTP status of the request that failed; null when it says none. */
	readonly status: number | null;
	/** The kind of error; null when it says none. */
	readonly kind: string | null;
	/** Its own words; empty when only the model spoke. */
	readonly words: string;
};

const isOfServer = (status: number): boolean =>
	status === 408 || status === 429 || status >= 500;

/** Whether a turn that failed so may go on once the connection is back. */
export const outageOf = ({ status, kind, words }: Failure): Outage => {
	if (status !== null) return isOfServer(status) ? "known" : null;
	if (kind !== null && kind !== "unknown")
		return KINDS.has(kind) ? "known" : null;
	return SERVER.test(words) || CONNECTION.test(words) ? "words" : null;
};

/** How long the night waits after the nth such end in a row (ms). */
export const outageWait = (n: number): number =>
	Math.min(n * STEP_MS, LONGEST_MS);

/** Whether a session of another `odin run` of the repository ended well since `since` (ms);
    `own` is the log folder of this one. */
export const endedWellSince = (
	commonDir: AbsPath,
	own: AbsPath,
	since: number,
): boolean => {
	const folder = join(commonDir, "odin", "run");
	if (!existsSync(folder)) return false;
	return readdirSync(folder)
		.filter((name) => name !== basename(own))
		.map((name) => join(folder, name, "steps.jsonl"))
		.filter((file) => existsSync(file))
		.flatMap((file) => linesIn(readFileSync(file, "utf-8")))
		.some(
			({ event, outcome, at }) =>
				(event === "asked" || (event === "ended" && outcome === "finished")) &&
				Date.parse(String(at)) >= since,
		);
};
