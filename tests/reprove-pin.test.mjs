// tests/reprove-pin.test.mjs — `reprove-red --expect green`, a refactor pin's proof
// (A2): the named tests run at the base as they do for a red re-proof, but the pin holds
// only when they all pass there. Every other bucket is changes-required with a reason
// true to its bucket, `unavailable` is uncertain with ready re-run calls, a broken run
// stays broken. `--expect red`, the default, prints and judges exactly what no flag
// does. The helper's `pin:` line and the odin envelope's summary say the same thing.

import { afterEach, describe, expect, it } from "vitest";
import {
	formatReproveRed,
	ReproveUsageError,
	runReproveRed,
} from "../skills/_shared/reprove-red.mjs";
import {
	cleanup,
	runHelper,
	TEST_TIMEOUT,
} from "./fixtures/reprove-red-harness.mjs";
import {
	JS_ID,
	JS_SYNTAX_LOAD,
	jsBucket,
	jsImportsSliceModule,
	jsUntouchedPin,
	jsWhole,
	jsWholeReport,
	junit,
	noTests,
	PY_Y,
	pyInternalError,
	pyOnlyUnavailable,
	pyUntouchedPin,
} from "./fixtures/reprove-red-scenarios.mjs";
import { validate } from "./helpers/json-schema.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

afterEach(cleanup);

const TIMEOUT = scaled(TEST_TIMEOUT);

/** `args` with `--expect <value>` ahead of the rest. */
const expecting = (value, { repo, args }) => ({
	repo,
	args: ["--expect", value, ...args],
});

const schema = () => runOdin(["reprove-red", "--schema"]).json();

/** `odin reprove-red` on the call, its envelope checked against the schema. */
const judged = ({ repo, args }) => {
	const res = runOdin(["reprove-red", ...args], repo);
	const env = res.json();
	expect(validate(env, schema())).toEqual([]);
	return { status: res.status, env, data: env.data };
};

/** The helper's `pin:` line for the call. */
const pinLine = ({ repo, args }) => {
	const text = formatReproveRed(runReproveRed({ args, cwd: repo }));
	return text.split("\n").find((line) => line.startsWith("pin: "));
};

/** A reason with each run's own scratch folder name made one. */
const sameScratch = (text) => text.replace(/odin-rr-\w+/g, "odin-rr-<run>");

/** The helper's line and the envelope agree: `pin: <verdict>: <reason>`, and the
    summary ends with the same reason. */
const expectParity = (call, env) => {
	const reason = env.summary.split(": ").slice(1).join(": ");
	expect(sameScratch(pinLine(call))).toBe(
		sameScratch(`pin: ${env.verdict}: ${reason}`),
	);
};

const FAILS = "pin fails at base: the test does not describe current behaviour";

describe("A2: reprove-red --expect green", () => {
	it(
		"a named test passing at the base: acceptable, exit 0, outcome green, expect in data",
		() => {
			const s = expecting("green", jsBucket("passed", 0));
			const { status, env, data } = judged(s);
			expect(status).toBe(0);
			expect(env).toMatchObject({ status: "ok", verdict: "acceptable" });
			expect(data).toMatchObject({ outcome: "green", expect: "green" });
			expect(env.summary).toMatch(/^reprove-pin acceptable at [0-9a-f]{12}: /);
			expectParity(s, env);
			const lines = runHelper(s.args, s.repo).stdout.trimEnd().split("\n");
			expect(lines[2]).toBe("expect: green");
			expect(lines.at(-2)).toBe(`pin: acceptable: ${JS_ID} passed at base`);
			expect(lines.at(-1)).toBe("result: green");
		},
		TIMEOUT,
	);

	it.each([
		["failed", FAILS],
		["skipped", "pin skipped at base"],
		["mixed", "pin mixed at base: its records disagree"],
		["not-found", "pin not found at base"],
		["failed-to-load", "pin failed to load at base"],
	])(
		"a named test %s: changes-required, exit 1, a reason true to its bucket",
		(bucket, reason) => {
			const s = expecting("green", jsBucket(bucket));
			const { status, env, data } = judged(s);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data.tests).toEqual([
				expect.objectContaining({ id: JS_ID, bucket }),
			]);
			expect(env.summary).toContain(`${JS_ID}: ${reason}`);
			if (bucket !== "failed")
				expect(env.summary).not.toContain(
					"does not describe current behaviour",
				);
			expectParity(s, env);
		},
		TIMEOUT,
	);

	it.each(["green", "red"])(
		"--expect %s: a run whose report has no test of the file says so, and names --config (odin#134)",
		(expect_) => {
			const none =
				"the runner collected no test in tests/a.test.mjs; if another config holds it, pass --config <file>";
			const { repo, args } = jsWholeReport(junit(""));
			const s = expecting(expect_, { repo, args: ["--test", JS_ID, ...args] });
			const { status, env, data } = judged(s);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data.tests).toEqual([
				expect.objectContaining({
					id: JS_ID,
					bucket: "not-found",
					reason: none,
				}),
			]);
			expect(env.diagnostics.join("\n")).toContain(none);
			expect(env.summary).not.toContain("pin not found at base");
			if (expect_ === "green")
				expect(env.summary).toContain(`${JS_ID}: ${none}`);
		},
		TIMEOUT,
	);

	it(
		"a whole run that collected no test and exits 1 is no-tests, never red (odin#134)",
		() => {
			const { repo, args } = jsWholeReport(junit(""));
			const { env, data } = judged({ repo, args });
			expect(data.outcome).toBe("no-tests");
			expect(env.verdict).toBe("changes-required");
			expect(env.diagnostics.join("\n")).toContain("collected no test in");
		},
		TIMEOUT,
	);

	it(
		"a named test that cannot import at the base is changes-required, not a failing pin",
		() => {
			const s = expecting("green", jsImportsSliceModule());
			const { status, env, data } = judged(s);
			expect(status).toBe(1);
			expect(env.verdict).toBe("changes-required");
			expect(data.outcome).toBe("red (import)");
			expect(env.summary).toContain(`${JS_ID}: pin cannot import at base`);
			expect(env.summary).not.toContain("does not describe current behaviour");
			expectParity(s, env);
		},
		TIMEOUT,
	);

	it.each([
		{
			name: "a green whole run",
			scenario: () => jsWhole(0),
			code: 0,
			verdict: "acceptable",
			reason: "the whole run passed at base",
		},
		{
			name: "a red whole run",
			scenario: () => jsWhole(1),
			code: 1,
			verdict: "changes-required",
			reason: FAILS,
		},
		{
			name: "a slice with no test to run",
			scenario: noTests,
			code: 1,
			verdict: "changes-required",
			reason: "no pin test ran at base",
		},
		{
			name: "a whole run whose test file failed to load (odin#1)",
			scenario: () => jsWholeReport(junit(JS_SYNTAX_LOAD)),
			code: 1,
			verdict: "changes-required",
			reason: "pin failed to load at base",
		},
	])(
		"$name, no test named",
		({ scenario, code, verdict, reason }) => {
			const s = expecting("green", scenario());
			const { status, env } = judged(s);
			expect(status).toBe(code);
			expect(env.verdict).toBe(verdict);
			expect(env.summary).toContain(reason);
			expectParity(s, env);
		},
		TIMEOUT,
	);

	it(
		"a named test unavailable: uncertain, exit 0, a ready --expect green call to re-run it",
		() => {
			const s = expecting("green", pyOnlyUnavailable());
			const { status, env, data } = judged(s);
			expect(status).toBe(0);
			expect(env.verdict).toBe("uncertain");
			expect(data.tests).toEqual([
				expect.objectContaining({ id: PY_Y, bucket: "unavailable" }),
			]);
			expect(data.rerun).toHaveLength(1);
			expect(data.rerun[0]).toMatch(
				/^--expect green --commit [0-9a-f]{40} --test /,
			);
			expect(data.rerun[0]).toContain(`--test ${PY_Y}`);
			expectParity(s, env);
		},
		TIMEOUT,
	);

	it(
		"a broken run stays broken, exit 2",
		() => {
			const { status, env } = judged(expecting("green", pyInternalError()));
			expect(status).toBe(2);
			expect(env.verdict).toBe("broken");
			expect(env.data).toBeNull();
		},
		TIMEOUT,
	);

	it(
		"runs a pin the slice never touched (JS): its file is the run's test, never no-tests",
		() => {
			const s = jsUntouchedPin();
			const { status, env, data } = judged(s);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(data.copied).toEqual([]);
			expect(data.runner).toContain("tests/a.test.mjs");
		},
		TIMEOUT,
	);

	it(
		"runs a Python pin the slice never touched as a Python run, by its node id",
		() => {
			const s = pyUntouchedPin();
			const { status, env, data } = judged(s);
			expect(status).toBe(0);
			expect(env.verdict).toBe("acceptable");
			expect(data.runner).toContain(PY_Y);
		},
		TIMEOUT,
	);

	it.each([
		[["--expect", "blue"], "--expect needs red or green, got: blue"],
		[["--expect", "green", "--expect", "red"], "--expect given more than once"],
	])(
		"%j is a usage error, exit 2",
		(options, why) => {
			const s = jsBucket("passed", 0);
			const args = [...options, ...s.args];
			expect(() => runReproveRed({ args, cwd: s.repo })).toThrow(
				ReproveUsageError,
			);
			const cli = runHelper(args, s.repo);
			expect(cli.status).toBe(2);
			expect(cli.stderr).toBe(`reprove-red: broken: ${why}\n`);
			const res = runOdin(["reprove-red", ...args], s.repo);
			expect(res.status).toBe(2);
			expect(res.json().summary).toBe(why);
		},
		TIMEOUT,
	);

	it(
		"--expect red prints and judges exactly what no flag does",
		() => {
			for (const scenario of [() => jsBucket("failed"), () => jsWhole(0)]) {
				const s = scenario();
				const red = expecting("red", s);
				expect(runHelper(red.args, s.repo).stdout).toBe(
					runHelper(s.args, s.repo).stdout,
				);
				const plain = judged(s);
				const flagged = judged(red);
				expect(flagged.status).toBe(plain.status);
				expect(flagged.env.verdict).toBe(plain.env.verdict);
				expect(flagged.env.summary).toBe(plain.env.summary);
				expect(plain.data?.expect).toBeUndefined();
				if (plain.data !== null)
					expect({ ...flagged.data, args: plain.data.args }).toEqual({
						...plain.data,
						expect: "red",
					});
			}
		},
		TIMEOUT,
	);
});
