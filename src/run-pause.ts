// run-pause.ts: what `odin run` does when a turn ended at Claude's usage limit, as in
//   You've hit your limit · resets 6pm (Europe/Lisbon)
//   You've hit your weekly limit · resets Mon 12:00am
//   You've hit your Opus limit · resets 3:45pm
// Only a failed result that begins with such a message counts (isLimit): a limit of the
// plan, or any limit or budget that says when it resets, whatever name it has. Without a
// reset, a limit with another name (a spend limit, an individual one) needs a person, so
// it stops the run, as any other error does. The reset time is read in the time zone the
// message names, or this computer's when it names none (resetOf): a clock time, or one on
// a weekday, is the next such time after the message was said, or up to BEHIND_MS before
// it (a clock that is off); a date is the nearest one. A form with anything more, such as
// a year, is unreadable, never read without it. Then the run (pauseOf)
//   waits   until a minute after the reset, when that is at most MAX_WAIT_MS away, or
//           has passed already; RETRY_MS when the time cannot be read, which it says.
//           A run that waits holds no place of run.max_features;
//   stops   when the reset is further away, since the computer need not stay on for days;
//           when the limit came again right after going on MAX_AGAIN times in a row; or
//           when a limit without a readable time is still there after MAX_WAIT_MS.
// After the wait the same session gets CONTINUE (run.ts).
//
// Importable: isLimit, firstLine, resetOf, pauseOf, dayText, CONTINUE, MAX_WAIT_MS, RETRY_MS,
// MAX_AGAIN, Pause, Reset.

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
/** How far a reset may lie before its message, with a clock that is off. */
const BEHIND_MS = HOUR;
/** The most that is shown of a reset that cannot be read. */
const MAX_WORDS = 60;

/** What the session is told when it goes on. */
export const CONTINUE =
	"The usage limit has reset; continue where you stopped.";

/** The limits of a plan, which lift by themselves also when no reset is named. */
const PLAN =
	/^(?:you['’]ve hit your (?:(?:5-hour|weekly|session|daily|usage) )?limit|claude (?:ai )?usage limit reached|(?:5-hour|weekly|daily|session) limit reached)(?![\w-])/i;
/** Any limit or budget, whatever words name it, such as a model. */
const NAMED =
	/^(?:you['’]ve hit your (?:[^\s·|]+ ){0,8}?(?:limit|budget)|(?:[^\s·|]+ ){1,8}?limit reached)(?![\w-])/i;
/** Limits of one request, of a conversation or of how much runs at once: they are no use
    of the plan. */
const OTHER = /^[^·|]*\b(?:rate|context|tokens?|concurren\w+) limit/i;
/** The reset that a message names, up to the end of that part of the line. */
const NAMED_RESET = /\b(?:resets\b|reset (?:at|on)\b)[^·|]*/i;

/** The line that tells a limit; Claude Code may print advice on the lines after it. */
export const firstLine = (text: string): string =>
	text.trim().split("\n")[0] ?? "";

/** Whether `text`, the result of a failed turn, is a limit that a wait lifts: one of the
    plan, or any other that says when it resets. */
export const isLimit = (text: string): boolean => {
	const line = firstLine(text);
	if (PLAN.test(line)) return true;
	return NAMED.test(line) && NAMED_RESET.test(line) && !OTHER.test(line);
};

/** When a limit resets, and the time zone it was said in. */
export type Reset = { readonly at: number; readonly zone: string };

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const DAYS = "sun mon tue wed thu fri sat".split(" ");
const EPOCH = /\|(\d{10})\s*$/;
const DATE = String.raw`(?<month>[a-z]{3})[a-z]*\.?\s+(?<day>\d{1,2})`;
const WEEKDAY = String.raw`(?<weekday>sun|mon|tue|wed|thu|fri|sat)(?:s|nes|rs?|ur)?(?:day)?\.?`;
const CLOCK = String.raw`(?<hours>\d{1,2})(?::(?<minutes>\d{2}))?\s*(?<half>[ap]m)?`;
/** `6pm`, `18:30`, `Mon 12:00am` or `Dec 23, 11pm`, with what may follow on the line. */
const RESET = new RegExp(
	String.raw`\bresets?\s+(?:at\s+|on\s+)?(?:(?:${DATE}|${WEEKDAY}),?\s+(?:at\s+)?)?${CLOCK}(?![\w:])(?<rest>.*)`,
	"i",
);
/** `Dec 1`: a date alone, which is midnight UTC (the spend limit of a gateway). */
const RESET_DATE = new RegExp(
	String.raw`\bresets?\s+(?:on\s+)?${DATE}(?![\w:])(?<rest>.*)`,
	"i",
);
/** What may follow the time: its zone, as `(Europe/Lisbon)`, `(UTC)` or `UTC`, and then
    the end of that part of the line. Other letters, such as `BST`, name more than one
    zone. Any other word may change the time, so the reset then counts as unreadable. */
const AFTER =
	/^(?:\s*\(\s*(?<zone>[a-z_]+\/[\w+/-]+|utc|gmt)\s*\)|\s+(?<bare>utc|gmt)\b)?\s*(?:$|[.;·∙|])/i;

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
	/** The day of the week (0 is Sunday), or null when none is named. */
	readonly weekday: number | null;
};

/** The parts of a reset as the message has them. */
type Parts = { readonly [name: string]: string | undefined };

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

/** What the parts say; null when there is no such time or date. */
const whenOf = (parts: Parts): When | null => {
	const { hours = "0", minutes = "0" } = parts;
	const hour = hourOf(Number(hours), parts.half);
	const minute = Number(minutes);
	const date = dateOf(parts.month, parts.day);
	const isTime = hour !== null && minute <= 59;
	if (!isTime || date === undefined) return null;
	const name = parts.weekday?.toLowerCase();
	const weekday = name === undefined ? null : DAYS.indexOf(name);
	return { hour, minute, date, weekday };
};

/** The day of the week of the date on `wall`. */
const weekdayOf = (wall: Wall): number => new Date(utcOf(wall)).getUTCDay();

/** The next time from `from` on, on `weekday` if one is given, that the clock in `zone`
    shows this hour and minute. */
const nextClock = (
	zone: string,
	{ hour, minute, weekday }: When,
	from: number,
): number => {
	const today = wallOf(zone, from);
	const ahead = weekday === null ? 0 : (weekday - weekdayOf(today) + 7) % 7;
	const step = weekday === null ? 1 : 7;
	const [first, later] = [ahead, ahead + step].map((days) =>
		instantOf(zone, { ...today, day: today.day + days, hour, minute }),
	) as [number, number];
	return first < from ? later : first;
};

/** Whether the month of `wall` has its day: February 30 is none. */
const isRealDay = (wall: Wall): boolean =>
	new Date(utcOf(wall)).getUTCDate() === wall.day;

/** The moment, for a message said at `said`, that the clock in `zone` shows `when`; null
    for a day that no year near it has. */
const momentOf = (zone: string, when: When, said: number): number | null => {
	const { date, hour, minute } = when;
	if (date === null) return nextClock(zone, when, said - BEHIND_MS);
	// The year that puts it nearest: a date just passed is the past.
	const { year: now } = wallOf(zone, said);
	const away = (at: number): number => Math.abs(at - said);
	const [nearest = null] = [now - 1, now, now + 1]
		.map((year) => ({ year, ...date, hour, minute }))
		.filter(isRealDay)
		.map((wall) => instantOf(zone, wall))
		.sort((a, b) => away(a) - away(b));
	return nearest;
};

/** The zone named behind the time; without one, this computer's, or UTC for a date alone.
    Null when words follow that are not understood. */
const zoneIn = ({ rest = "", hours }: Parts): string | null => {
	const after = AFTER.exec(rest);
	if (after === null) return null;
	const other = hours === undefined ? "UTC" : localZone();
	return after.groups?.zone ?? after.groups?.bare ?? other;
};

/** The reset that `line` names, as its parts and its zone; null when it has no known
    form. */
const readReset = (
	line: string,
): { readonly parts: Parts; readonly zone: string } | null => {
	const parts = (RESET.exec(line) ?? RESET_DATE.exec(line))?.groups;
	if (parts === undefined) return null;
	const zone = zoneIn(parts);
	return zone === null ? null : { parts, zone };
};

/** When the limit that `text` tells resets, said at `said`; null when it cannot be read. */
export const resetOf = (text: string, said: number): Reset | null => {
	const line = firstLine(text);
	const epoch = EPOCH.exec(line);
	if (epoch !== null) return { at: Number(epoch[1]) * 1000, zone: localZone() };
	const found = readReset(line);
	if (found === null || !isZone(found.zone)) return null;
	const { parts, zone } = found;
	const when = whenOf(parts);
	const at = when === null ? null : momentOf(zone, when, said);
	return at === null ? null : { at, zone };
};

const pad = (n: number): string => String(n).padStart(2, "0");

/** `18:00 (Europe/Lisbon)`, or `Dec 23 23:00 (Europe/Lisbon)` with its day. */
const shown = ({ at, zone }: Reset, withDay = false): string => {
	const { month, day, hour, minute } = wallOf(zone, at);
	const date = withDay ? `${MONTHS[month - 1]} ${day} ` : "";
	return `${date}${pad(hour)}:${pad(minute)} (${zone})`;
};

/** `Dec 23 23:00 (Europe/Lisbon)`: the moment `at` on this computer's clock. */
export const dayText = (at: number): string =>
	shown({ at, zone: localZone() }, true);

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

/** ` ("resets soon")`: the reset that `text` names, when it names one. */
const wordsOfReset = (text: string): string => {
	const words = NAMED_RESET.exec(firstLine(text))?.[0].trim() ?? "";
	return words === "" ? "" : ` ("${words.slice(0, MAX_WORDS)}")`;
};

const unreadPause = (text: string, now: number, again: number): Pause =>
	again * RETRY_MS >= MAX_WAIT_MS
		? stop(
				`${LIMIT_TEXT}, and it was still there after ${MAX_WAIT_TEXT} of trying every ${RETRY_TEXT}`,
			)
		: {
				kind: "wait",
				until: now + RETRY_MS,
				line: `${LIMIT_TEXT}; its reset time cannot be read${wordsOfReset(text)}, so it tries again every ${RETRY_TEXT}${MEANWHILE}`,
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
    on `again` times in a row. `said` is when Claude Code printed it: a computer that
    slept sees it later, and its reset may lie between. */
export const pauseOf = (
	text: string,
	now: number,
	again: number,
	said = now,
): Pause => {
	const reset = resetOf(text, said);
	return reset === null
		? unreadPause(text, now, again)
		: resetPause(reset, now, again);
};
