// reprove-pin.mjs — the verdict of `reprove-red --expect green`, a refactor pin's proof
// (`Expected red: none — refactor pin`). The named tests ran at the base as a red
// re-proof runs them; the pin holds only when every one passed there, in every run of a
// `--repeat`. reprove-red.mjs prints this verdict as its `pin:` line and
// src/reprove-red.ts judges by it, so the two always say the same thing.
//
//   - every named test `passed` (or, naming none, a `green` whole run) -> acceptable;
//   - a named test in any other bucket, or a whole run `red`, `red (import)`,
//     `failed-to-load`, `no-tests` or `flaky` -> changes-required, the reason true
//     to its bucket: only a test that really failed says the pin does not describe
//     current behaviour;
//   - otherwise a named test `unavailable` under a `red (import)` run (the runner stopped
//     before reaching it) -> uncertain: re-run it alone;
//   - a broken run, or `unavailable` tests under any other run (an unreadable report)
//     -> broken, never a verdict (degrade-distinguishes-broken);
//   - a pin that would hold while a child process's import record is incomplete
//     (`childRecordsIncomplete`, odin#22) -> uncertain: its module list is partial, so
//     the developer judges it. A pin that does not hold stays changes-required.
//
// A call whose base is the commit itself runs on the candidate: a test in a JS/TS file
// ast-grep cannot read, whose proof is that it passes there (slice-preflight.mjs). It is
// told so, with the two ways out when it does not hold.
//
// Importable (pure): pinVerdict, UNREAD_WAYS.

const FAILS = "pin fails at base: the test does not describe current behaviour";

/** Why a named test in each bucket that is not a pass is not a held pin. */
const NOT_HELD = {
	failed: FAILS,
	"failed-import": "pin cannot import at base",
	skipped: "pin skipped at base",
	mixed: "pin mixed at base: its records disagree",
	"not-found": "pin not found at base",
	"failed-to-load": "pin failed to load at base",
	flaky: "pin flaky at base",
};

const held = (reason) => ({ verdict: "acceptable", reason });
const notHeld = (reason) => ({ verdict: "changes-required", reason });

/** The red runs of a `--repeat`, as `k/n`. */
const redRuns = ({ repeats = [] }) =>
	`${repeats.filter(({ outcome }) => outcome.startsWith("red")).length}/${repeats.length}`;

/** The verdict when no test is named: the whole run's outcome. */
const wholeRun = (result) => {
	switch (result.outcome) {
		case "green":
			return held("the whole run passed at base");
		case "red":
			return notHeld(FAILS);
		case "red (import)":
			return notHeld("pin cannot import at base");
		case "no-tests":
			return notHeld("no pin test ran at base");
		case "failed-to-load":
			return notHeld(NOT_HELD["failed-to-load"]);
		default:
			return notHeld(
				`pin flaky at base: the whole run red in ${redRuns(result)} runs`,
			);
	}
};

/** One named test's line in a reason: its id, why, and its own failure line. A test that is
    not there has a reason only when its whole file is not (the runner collected none), which
    says more than the bucket. */
const testReason = ({ id, bucket, reason }) => {
	if (reason === undefined) return `${id}: ${NOT_HELD[bucket]}`;
	return bucket === "not-found"
		? `${id}: ${reason}`
		: `${id}: ${NOT_HELD[bucket]} (${reason})`;
};

/** The verdict on named tests none of which failed the pin, some `unavailable`. */
const unavailableVerdict = (result, unavailable) => {
	const ids = unavailable.map(({ id }) => id).join(", ");
	if (result.outcome === "red (import)")
		return {
			verdict: "uncertain",
			reason: `${ids}: unavailable at base (the run stopped before it): re-run each alone`,
		};
	return {
		broken: `report ${result.report}: named tests unavailable in a ${result.outcome} run`,
	};
};

/** A held pin downgraded to uncertain when a child import record is incomplete. */
const childChecked = (result, verdict) =>
	verdict.verdict === "acceptable" && result.childRecordsIncomplete === true
		? {
				verdict: "uncertain",
				reason: `${verdict.reason}; child import record incomplete: its module list is partial`,
			}
		: verdict;

/** The pin verdict on a re-proof result (see the header): `{ verdict, reason }`, or
    `{ broken }` when the run cannot judge the pin. */
export const pinVerdict = (result) => {
	const verdict = heldOrNot(result);
	if ("broken" in verdict) return verdict;
	const checked = childChecked(result, verdict);
	return result.base === result.commit ? onCandidate(checked) : checked;
};

/** What to do when the test of a file ast-grep cannot read does not pass. */
export const UNREAD_WAYS =
	"fix the test or the code, or move the test to a file of its own that ast-grep can read (an earlier slice's test stays in its file: move the code ast-grep cannot read out of it)";

/** The verdict of a run on the candidate itself, told as one. */
const onCandidate = ({ verdict, reason }) => {
	const told = reason
		.replaceAll(FAILS, "test fails at the candidate")
		.replaceAll(" at base", " at the candidate");
	return {
		verdict,
		reason: verdict === "changes-required" ? `${told}: ${UNREAD_WAYS}` : told,
	};
};

/** The pin verdict before the child check (see pinVerdict). */
const heldOrNot = (result) => {
	if (result.outcome === "broken")
		return { broken: `run broken: ${result.broken}` };
	if (result.tests.length === 0) return wholeRun(result);
	const failing = result.tests.filter(({ bucket }) => bucket in NOT_HELD);
	if (failing.length > 0) return notHeld(failing.map(testReason).join("; "));
	const unavailable = result.tests.filter(
		({ bucket }) => bucket === "unavailable",
	);
	if (unavailable.length > 0) return unavailableVerdict(result, unavailable);
	const elsewhere =
		result.outcome === "green"
			? ""
			: ` (the run's ${result.outcome} came from other tests)`;
	return held(
		`${result.tests.map(({ id }) => id).join(", ")} passed at base${elsewhere}`,
	);
};
