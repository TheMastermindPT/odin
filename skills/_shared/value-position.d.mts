// Types of value-position.mjs, for src/ and the tests (allowJs is off).

/** The scan's `prev` after a regular expression or a JSX element. */
export declare const VALUE: "value";

/** What a scan has read so far: the last code character (or VALUE, or "" at the
    start), the index just past it, and the `(` of the last closed parentheses. */
export type ValueScan = {
	readonly prev: string;
	readonly prevEnd: number;
	readonly parenAt: number;
};

/** True when a value can start after the code the scan has read so far. */
export declare const expectsValue: (scan: ValueScan, source: string) => boolean;
