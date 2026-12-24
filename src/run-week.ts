// run-week.ts: how many features `odin run` moves at once near Claude's weekly usage limit
// (`run.weekly_limit` in `.odin/config.json`), so that the last part of the week goes to
// features that get finished. Work never stops before the limit itself: at the limit the
// run waits or stops as run-pause.ts says.
//
// The week is read from one of two sources (run-week-file.ts):
//   weekInEvent   what a session at work prints by itself: a `rate_limit_event` whose
//                 `rate_limit_info.unifiedWindows.seven_day` holds `utilization` (0 to 1)
//                 and `resetsAt` (seconds since 1970). Claude Code does not document
//                 `unifiedWindows`, and either may be left out;
//   weekInReport  the answer to `/usage`: `usage_report.rate_limits.limits[]`, documented
//                 as experimental, the row of kind `weekly_all` with `percent` (0 to 100)
//                 and `resets_at` (ISO). The rows of one model alone (`weekly_scoped`) do
//                 not count: which model the next step uses is not known here.
// A value in another form is told apart from one that is not there, and never guessed.
//
// The lower number holds only for a new feature and between two steps: a step that was
// started may always go on (run.ts).
//
// Importable: weekInEvent, weekInReport, newerWeek, placesOf, normalPlaces, Week, Places.

import type { RunConfig } from "../skills/_shared/odin-config.mjs";
import type { Event } from "./run-host.ts";
import { dayText } from "./run-pause.ts";

const HOUR_MS = 3_600_000;
/** A reset further away than this is no reset of a week: the unit must have changed. */
const FAR_MS = 8 * 24 * HOUR_MS;
/** A share may be a little over the limit; a higher one is in another unit. */
const MOST_PERCENT = 105;

/** The percent of the week's usage that is used, and when the week resets (ms). */
export type Week = { readonly percent: number; readonly resetsAt: number };

/** The week with these numbers; null when they can be none of a week read at `now`. */
const weekOf = (percent: number, resetsAt: number, now: number): Week | null =>
	percent >= 0 && percent <= MOST_PERCENT && Math.abs(resetsAt - now) <= FAR_MS
		? { percent, resetsAt }
		: null;

/** `week` when it is newer than `kept`; else null. An event has no time of its own, and a
    run that follows a session again reads its old ones once more. So the order comes from
    the week itself: one that resets later is newer, and within one the share only grows. */
export const newerWeek = (kept: Week | null, week: Week): Week | null => {
	const later = week.resetsAt - (kept?.resetsAt ?? 0);
	if (kept === null || later > HOUR_MS) return week;
	return later >= -HOUR_MS && week.percent >= kept.percent ? week : null;
};

/** What a session's `event` says of the week: null when it says nothing. */
export const weekInEvent = (
	{ type, rate_limit_info }: Event,
	now: number,
): Week | "unreadable" | null => {
	if (type !== "rate_limit_event") return null;
	const { seven_day } = Object(Object(rate_limit_info).unifiedWindows);
	const { utilization = null, resetsAt } = Object(seven_day);
	if (utilization === null) return null;
	// Not 56.99999999999999 for 0.57.
	const percent =
		typeof utilization === "number" ? Math.round(utilization * 1e6) / 1e4 : NaN;
	return weekOf(percent, Number(resetsAt) * 1000, now) ?? "unreadable";
};

/** The week in the `events` that answered `/usage`, or why there is none. */
export const weekInReport = (
	events: readonly Event[],
	now: number,
): Week | string => {
	const report = events.find(
		(event) => Object(event.usage_report) === event.usage_report,
	);
	if (report === undefined) return "Claude Code gave no usage report";
	const { limits } = Object(Object(report.usage_report).rate_limits);
	const rows: readonly unknown[] = Array.isArray(limits) ? limits : [];
	const row = rows.map(Object).find(({ kind }) => kind === "weekly_all");
	if (row === undefined) return "the usage report names no weekly limit";
	const percent = typeof row.percent === "number" ? row.percent : NaN;
	return (
		weekOf(percent, Date.parse(String(row.resets_at)), now) ??
		"the usage report has a form odin does not know"
	);
};

/** How many features may be at work at once, the setting that says so, and when that is 0,
    from when on it is not. */
export type Places = {
	readonly most: number;
	readonly why: string;
	readonly until: string | null;
};

/** The places without the week. */
export const normalPlaces = (max_features: number): Places => ({
	most: max_features,
	why: `run.max_features allows ${max_features}`,
	until: null,
});

/** The places at `now`, with the last reading of the week, null without one. */
export const placesOf = (
	week: Week | null,
	now: number,
	{ max_features, weekly_limit }: RunConfig,
): Places => {
	const normal = normalPlaces(max_features);
	const { steps, ignore_if_reset_within_hours: hours } = weekly_limit;
	if (week === null || week.resetsAt - now <= hours * HOUR_MS) return normal;
	const { percent, resetsAt } = week;
	const reached = steps.filter(({ from }) => percent >= from);
	const most = Math.min(...reached.map((step) => step.max_features));
	if (most >= max_features) return normal;
	return {
		most,
		why: `run.weekly_limit allows ${most}, since ${Math.floor(percent)}% of the week's Claude usage is used (it resets at ${dayText(resetsAt)})`,
		until: most === 0 ? dayText(resetsAt - hours * HOUR_MS) : null,
	};
};
