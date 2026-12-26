// reprove-pytest.mjs: what the end of a Python run means to reprove-red.mjs: its run line,
// from pytest's exit code (codeRunLine), and why no test ran at all (loadReasons).
//
// Importable: codeRunLine, loadReasons.

import { existsSync, readFileSync } from "node:fs";
import { pytestFaultReason } from "./reprove-junit.mjs";

// pytest's exit codes 2–4 (pytest.ExitCode); 0, 1 and 5 have run lines of their own.
const PYTEST_EXIT = {
	2: "collection error or interrupted",
	3: "internal error",
	4: "usage error",
};

/** The outcome of pytest's exit code, undefined when it proves nothing. An exit 1 is red,
    and an exit 0 green, only when the report it promised can be read (`readable`). */
const pytestOutcome = (code, readable) => {
	if (code === 5) return "no-tests";
	if (!readable) return undefined;
	return { 0: "green", 1: "red" }[code];
};

const exitWhy = (code) => {
	if (code === 0 || code === 1) return "no readable report";
	return Object.hasOwn(PYTEST_EXIT, code)
		? PYTEST_EXIT[code]
		: "unknown exit code";
};

/** The run line: pytest's meanings for a Python run, else non-zero is red. `stop` tells why
    a pytest run that proves nothing ended (pytest-stop.mjs), asked only then. */
export const codeRunLine = (code, { python, promisesReport, report, stop }) => {
	if (!python) return `result: ${code === 0 ? "green" : "red"}`;
	const readable = !promisesReport || report.records !== undefined;
	const outcome = pytestOutcome(code, readable);
	if (outcome !== undefined) return `result: ${outcome}`;
	const { why = exitWhy(code), detail } = stop();
	return `result: broken: exit ${code} (pytest: ${why})${detail}`;
};

const CONFTEST_LOAD = "ImportError while loading conftest ";

/** The reasons of the report's collection error records (no class name), or undefined
    when it has none, so an exit 4 without them still reads the conftest log. */
const collectionReasons = (report) => {
	const reasons = (report.records ?? [])
		.filter((r) => r.fault && r.classname === "")
		.map((r) => pytestFaultReason(r.fault));
	return reasons.length > 0 ? reasons : undefined;
};

/** The one-line reasons of the load failures that stopped a Python run before any test
    ran: the collection error records in the report (D9) on exit 2, or on exit 4 when a
    test named by node id could not be collected ("found no collectors"; issue #4), else
    exit 4's conftest failure in the log (`conftest`, as
    no report is written); undefined for any other run. */
export const loadReasons = (code, report, log) => {
	const collected = (code === 2 || code === 4) && collectionReasons(report);
	if (collected) return { reasons: collected };
	if (code !== 4 || !existsSync(log)) return undefined;
	const text = readFileSync(log, "utf-8");
	const at = text.indexOf(CONFTEST_LOAD);
	if (at < 0) return undefined;
	const conftest = pytestFaultReason({ message: "", body: text.slice(at) });
	return { reasons: [conftest], conftest };
};
