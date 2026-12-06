// timeout.mjs — time limits for tests that survive a loaded machine.
//
// `scaled(ms)` multiplies a test's time limit by ODIN_TEST_TIMEOUT_SCALE (default 1),
// so a busy developer machine can run with ODIN_TEST_TIMEOUT_SCALE=3 (`pnpm test:local`)
// while CI keeps the real limits. Use it for per-test timeouts of tests that spawn
// processes, for spawn kill timeouts, and for wall-clock bounds ("took under 2000 ms"):
// the bound stays real, it only stretches with the scale. Never use it to loosen
// anything that is not a time.
//
// A scale that is set but is not a positive number throws: a typo must not quietly run
// with a scale of 1.

const SCALE_VARIABLE = "ODIN_TEST_TIMEOUT_SCALE";

/** The scale factor named by `raw` (the variable's value): 1 when unset or empty, else a
    positive finite number. Anything else throws, naming the variable and the value. */
export function parseScale(raw) {
	if (raw === undefined || raw.trim() === "") return 1;
	const scale = Number(raw);
	if (!Number.isFinite(scale) || scale <= 0) {
		throw new Error(
			`${SCALE_VARIABLE} must be a positive number (like 3), got: ${JSON.stringify(raw)}`,
		);
	}
	return scale;
}

/** The scale ODIN_TEST_TIMEOUT_SCALE sets for this process. */
export const timeoutScale = () => parseScale(process.env[SCALE_VARIABLE]);

/** `ms` stretched by the timeout scale, rounded up to a whole millisecond. */
export const scaled = (ms, scale = timeoutScale()) => Math.ceil(ms * scale);
