// Types of night-times.mjs, for src/ (allowJs is off).

/** When a night ends unless it is told otherwise. */
export declare const MORNING: string;
/** The longest a night may last, in milliseconds. */
export declare const MAX_NIGHT_MS: number;
/** True for a time of the day, from 00:00 to 23:59. */
export declare const isClockTime: (text: unknown) => text is string;
/** `date` as `HH:MM` on this computer's clock. */
export declare const clockOf: (date: Date) => string;
/** `date` as `YYYY-MM-DD` on this computer's clock. */
export declare const dayOf: (date: Date) => string;
/** The next moment after `date` that the clock shows `time`. */
export declare const nextAt: (time: string, date: Date) => Date;
/** The last moment, `date` itself included, that the clock showed `time`. */
export declare const lastAt: (time: string, date: Date) => Date;
/** The latest a night that starts at `from` may end. */
export declare const latestEnd: (from: Date) => Date;
