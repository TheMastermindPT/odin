// run-pause.ts: what `odin run` does when a turn ended at Claude's usage limit, as in
//   You've hit your limit · resets 6pm (Europe/Lisbon)
//   You've hit your weekly limit · resets Dec 23, 11pm
// Only a failed result that begins with such a message counts (isLimit); any other error
// stops the run as before. The reset time is read in the time zone the message names, or
// this computer's when it names none (resetOf). Then the run (pauseOf)
//   waits   until a minute after the reset, when that is at most MAX_WAIT_MS away, or
//           has passed already (a clock that is off: a clock time less than MAX_WAIT_MS
//           ago, or a date nearer behind than ahead); RETRY_MS when the time cannot be
//           read. A run that waits holds no place of run.max_features;
//   stops   when the reset is further away, since the computer need not stay on for days;
//           when the limit came again right after going on MAX_AGAIN times in a row; or
//           when a limit without a readable time is still there after MAX_WAIT_MS.
// After the wait the same session gets CONTINUE (run.ts).
//
// Importable: isLimit, resetOf, pauseOf, CONTINUE, MAX_WAIT_MS, RETRY_MS, MAX_AGAIN,
// Pause, Reset.

const MIN = 60_000;
const HOUR = 60 * MIN;

/** The longest wait for a reset; one further away stops the run. */
export const MAX_WAIT_MS = 12 * HOUR;
/** How long to wait when the reset time cannot be read, between tries. */
export const RETRY_MS = 15 * MIN;
/** How many times in a row the limit may come right after going on. */
export const MAX_AGAIN = 3;
/** How long after the reset the run goes on: the limit may lift a little late. */
const SLACK_MS = MIN;

/** What the session is told when it goes on. */
export const CONTINUE =
	"The usage limit has reset; continue where you stopped.";

const LIMIT =
	/^(?:you['’]ve hit your (?:(?:5-hour|weekly|session|daily|usage) )?limit|claude (?:ai )?usage limit reached|(?:5-hour|weekly|daily|session) limit reached)(?![\w-])/i;

/** Whether `text`, the result of a failed turn, is Claude's usage limit. */
export const isLimit = (text: string): boolean => LIMIT.test(text.trim());

/** When a limit resets, and the time zone it was said in. */
export type Reset = { readonly at: number; readonly zone: string };

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const EPOCH = /\|(\d{10})\s*$/;
/** `6pm`, `18:30` or `Dec 23, 11pm`, with what may follow on the line left out. */
const TIME = String.raw`(?:[a-z]{3}[a-z]*\.?\s+\d{1,2},?\s+(?:at\s+)?)?\d{1,2}(?::\d{2})?\s*(?:[ap]m)?`;
const RESET = new RegExp(
	String.raw`\bresets?\s+(?:at\s+)?(${TIME})(?![\w:])(?:\s*\(([^()]+)\))?`,
	"i",
);
const WHEN =
	/^(?:([a-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*([ap]m)?$/i;

type Wall = {
	readonly year: number;
	readonly month: number;
	readonly day: number;
	readonly hour: number;
	readonly minute: number;
};

const localZone = (): string =>
	Intl.DateTimeFormat().resolvedOptions().timeZone;

const isZone = (zone: string): boolean => {
	try {
		Intl.DateTimeFormat("en-US", { timeZone: zone });
		return true;
	} catch {
		return false;
	}
};

/** The clock on the wall in `zone` at `ms`. */
const wallOf = (zone: string, ms: number): Wall & { second: number } => {
	const parts = Intl.DateTimeFormat("en-US", {
		timeZone: zone,
		hourCycle: "h23",
		year: "numeric",
		month: "numeric",
		day: "numeric",
		hour: "numeric",
		minute: "numeric",
		second: "numeric",
	}).formatToParts(ms);
	const get = (type: string): number =>
		Number(parts.find((part) => part.type === type)?.value);
	return {
		year: get("year"),
		month: get("month"),
		day: get("day"),
		hour: get("hour"),
		minute: get("minute"),
		second: get("second"),
	};
};

const utcOf = ({ year, month, day, hour, minute }: Wall, second = 0): number =>
	Date.UTC(year, month - 1, day, hour, minute, second);

/** How far `zone` is ahead of UTC at `ms`. */
const offsetAt = (zone: string, ms: number): number => {
	const wall = wallOf(zone, ms);
	return utcOf(wall, wall.second) - Math.floor(ms / 1000) * 1000;
};

/** The moment the clock in `zone` shows `wall`. */
const instantOf = (zone: string, wall: Wall): number => {
	const guess = utcOf(wall);
	const first = guess - offsetAt(zone, guess);
	return guess - offsetAt(zone, first);
};

type When = Omit<Wall, "year" | "month" | "day"> & {
	/** The month (1 to 12) and day, or null for the next time the clock shows it. */
	readonly date: { readonly month: number; readonly day: number } | null;
};

const hourOf = (hour: number, half: string | undefined): number | null => {
	if (half === undefined) return hour <= 23 ? hour : null;
	if (hour < 1 || hour > 12) return null;
	return (hour % 12) + (half.toLowerCase() === "pm" ? 12 : 0);
};

const dateOf = (
	month: string | undefined,
	day: string | undefined,
): When["date"] | undefined => {
	if (month === undefined) return null;
	const index = MONTHS.findIndex(
		(name) => name.toLowerCase() === month.toLowerCase(),
	);
	const number = Number(day);
	return index < 0 || number < 1 || number > 31
		? undefined
		: { month: index + 1, day: number };
};

/** `6pm`, `18:30` or `Dec 23, 11pm`; null for anything else. */
const whenOf = (text: string): When | null => {
	const found = WHEN.exec(text.trim());
	if (found === null) return null;
	const [, month, day, hours = "", minutes = "0", half] = found;
	const hour = hourOf(Number(hours), half);
	const minute = Number(minutes);
	const date = dateOf(month, day);
	const isTime = hour !== null && minute <= 59;
	return isTime && date !== undefined ? { hour, minute, date } : null;
};

/** The next moment, from about `now`, that the clock in `zone` shows `when`. */
const nextAt = (
	zone: string,
	{ hour, minute, date }: When,
	now: number,
): number => {
	const today = wallOf(zone, now);
	if (date === null) {
		const at = instantOf(zone, { ...today, hour, minute });
		return at < now - MAX_WAIT_MS
			? instantOf(zone, { ...today, day: today.day + 1, hour, minute })
			: at;
	}
	// The year that puts it nearest to now: a date just passed is the past.
	const years = [today.year - 1, today.year, today.year + 1];
	const ats = years.map((year) =>
		instantOf(zone, { year, ...date, hour, minute }),
	);
	const away = (at: number): number => Math.abs(at - now);
	return ats.reduce((best, at) => (away(at) < away(best) ? at : best));
};

/** When the limit that `text` tells resets, seen at `now`; null when it cannot be read. */
export const resetOf = (text: string, now: number): Reset | null => {
	const line = text.trim().split("\n")[0] ?? "";
	const epoch = EPOCH.exec(line);
	if (epoch !== null) return { at: Number(epoch[1]) * 1000, zone: localZone() };
	const found = RESET.exec(line);
	if (found === null) return null;
	const zone = found[2]?.trim() ?? localZone();
	const when = whenOf(found[1] ?? "");
	if (when === null || !isZone(zone)) return null;
	return { at: nextAt(zone, when, now), zone };
};

const pad = (n: number): string => String(n).padStart(2, "0");

/** `18:00 (Europe/Lisbon)`, or `Dec 23 23:00 (Europe/Lisbon)` with its day. */
const shown = ({ at, zone }: Reset, withDay = false): string => {
	const { month, day, hour, minute } = wallOf(zone, at);
	const date = withDay ? `${MONTHS[month - 1]} ${day} ` : "";
	return `${date}${pad(hour)}:${pad(minute)} (${zone})`;
};

/** What the run does at the limit: wait until a moment, saying a line, or stop. */
export type Pause =
	| { readonly kind: "wait"; readonly until: number; readonly line: string }
	| { readonly kind: "stop"; readonly why: string };

const LIMIT_TEXT = "Claude usage limit reached";
/** The end of every line said when the run waits: it holds no place of
    run.max_features meanwhile (run-limit.ts). */
const MEANWHILE =
	", and another feature may start meanwhile. Stop with Ctrl+C.";
const RETRY_TEXT = `${RETRY_MS / MIN} min`;
const MAX_WAIT_TEXT = `${MAX_WAIT_MS / HOUR} h`;

const stop = (why: string): Pause => ({ kind: "stop", why });

const unreadPause = (now: number, again: number): Pause =>
	again * RETRY_MS >= MAX_WAIT_MS
		? stop(
				`${LIMIT_TEXT}, and it was still there after ${MAX_WAIT_TEXT} of trying every ${RETRY_TEXT}`,
			)
		: {
				kind: "wait",
				until: now + RETRY_MS,
				line: `${LIMIT_TEXT}; its reset time cannot be read, so it tries again every ${RETRY_TEXT}${MEANWHILE}`,
			};

const resetPause = (reset: Reset, now: number, again: number): Pause => {
	if (again >= MAX_AGAIN)
		return stop(
			`${LIMIT_TEXT} again right after going on, ${MAX_AGAIN} times in a row; it resets at ${shown(reset, true)}`,
		);
	if (reset.at <= now)
		return {
			kind: "wait",
			until: now + SLACK_MS,
			line: `${LIMIT_TEXT}; its reset time ${shown(reset)} has passed already, so it goes on in ${SLACK_MS / MIN} min${MEANWHILE}`,
		};
	const until = reset.at + SLACK_MS;
	if (until - now > MAX_WAIT_MS)
		return stop(
			`${LIMIT_TEXT}; it resets at ${shown(reset, true)}, more than ${MAX_WAIT_TEXT} from now, so odin run stops instead of waiting`,
		);
	return {
		kind: "wait",
		until,
		line: `${LIMIT_TEXT}; going on by itself at ${shown(reset)}${MEANWHILE}`,
	};
};

/** What to do at the limit that `text` tells, at `now`, when it came right after going
    on `again` times in a row. */
export const pauseOf = (text: string, now: number, again: number): Pause => {
	const reset = resetOf(text, now);
	return reset === null
		? unreadPause(now, again)
		: resetPause(reset, now, again);
};
