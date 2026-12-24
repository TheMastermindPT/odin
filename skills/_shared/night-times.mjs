// night-times.mjs: the hours of `odin night`, all by this computer's own clock: a time of
// the day as text (`23:00`), its next and its last moment, and where a night ends.
//
// Importable: MORNING, MAX_NIGHT_MS, isClockTime, clockOf, dayOf, nextAt, lastAt,
// latestEnd. Pure.

/** When a night ends unless it is told otherwise. */
export const MORNING = "08:00";
export const MAX_NIGHT_MS = 12 * 60 * 60 * 1000;

const CLOCK_TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** True for a time of the day, from 00:00 to 23:59. */
export const isClockTime = (text) =>
	typeof text === "string" && CLOCK_TIME.test(text);

const padded = (parts, between) =>
	parts.map((part) => String(part).padStart(2, "0")).join(between);

/** `date` as `HH:MM`. */
export const clockOf = (date) =>
	padded([date.getHours(), date.getMinutes()], ":");

/** `date` as `YYYY-MM-DD`. */
export const dayOf = (date) =>
	padded([date.getFullYear(), date.getMonth() + 1, date.getDate()], "-");

/** The moment the clock shows `time`, `days` after the day of `date`. */
const onDay = (time, date, days) => {
	const [, hours, minutes] = CLOCK_TIME.exec(time);
	return new Date(
		date.getFullYear(),
		date.getMonth(),
		date.getDate() + days,
		Number(hours),
		Number(minutes),
	);
};

/** The next moment after `date` that the clock shows `time`: tomorrow's when it has
    passed today. */
export const nextAt = (time, date) => {
	const today = onDay(time, date, 0);
	return today > date ? today : onDay(time, date, 1);
};

/** The last moment, `date` itself included, that the clock showed `time`. */
export const lastAt = (time, date) => {
	const today = onDay(time, date, 0);
	return today <= date ? today : onDay(time, date, -1);
};

/** The latest a night that starts at `from` may end. */
export const latestEnd = (from) => new Date(from.getTime() + MAX_NIGHT_MS);
