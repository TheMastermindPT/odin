// odin-cross-agy-captures.test.ts - `odin cross run --driver agy` on agy 1.5.18's real
// `--output-format json` wrapper. The fake agy (tests/fixtures/cross/fake-agy.mjs, mode
// `replay`) prints trimmed copies of the five captures of 2026-11-27, built here from
// parts: no conversation id, no home or temp path, a shortened `json_schema`.
// Pinned: a SUCCESS wrapper's `structured_output` is the answer and `response` (free text
// that carries absolute paths) is never read, shown or logged; a SUCCESS wrapper with no
// `structured_output` is broken, naming the denied tools and the turns; an ERROR wrapper,
// whatever the exit code, is classified from its `error` text plus stderr: a sign-in
// failure is unavailable, anything else broken with the first line of `error`, home paths
// redacted, at most 200 characters; any other output is broken, naming its keys only.

import { writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	callCross,
	cleanupCrossFixtures,
	crossRepo,
	finding,
} from "./helpers/cross.ts";
import { runOdin } from "./helpers/odin.ts";
import { scaled } from "./helpers/timeout.mjs";

const TEST_TIMEOUT = scaled(60_000);
const T3_POINTER = "use the T3 delegate_task path and odin cross ingest";

afterEach(cleanupCrossFixtures);

/** Free text that must never reach any output: it stands for `response`'s paths. */
const RESPONSE_MARK = "RESPONSE-MARK";

/** A path-like string in `response`, built from parts so no real path is written. */
const chatter = (): string =>
	[
		"I have created the implementation plan in [plan.md](file:///",
		["HOME", ".gemini", "brain", "plan.md"].join("/"),
		`). ${RESPONSE_MARK} Please review and approve it.\n`,
	].join("");

/** The fields every captured wrapper has, trimmed. */
const wrapper = (fields: Record<string, unknown>) => ({
	conversation_id: "fake-conversation",
	duration_seconds: 0,
	usage: { total_tokens: 0 },
	...fields,
});

const SHORT_SCHEMA = { title: "odin cross review answer (schema 1)" };

type Replay = {
	readonly stdout: string;
	readonly stderr?: string;
	readonly exit?: number;
};

const json = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** A SUCCESS wrapper holding `answer`, its response led by `lead` (plan-mode chatter). */
const answered = (answer: unknown, lead = ""): Replay => ({
	stdout: json(
		wrapper({
			status: "SUCCESS",
			response: `${lead}${JSON.stringify(answer)}\n`,
			num_turns: lead ? 2 : 1,
			structured_output: answer,
			json_schema: SHORT_SCHEMA,
		}),
	),
});

/** The five captures, trimmed. */
const CAPTURES = {
	success: (answer: unknown): Replay => answered(answer),
	planWrite: (answer: unknown): Replay => answered(answer, chatter()),
	denied: (): Replay => ({
		stdout: json(
			wrapper({
				status: "SUCCESS",
				response: chatter(),
				num_turns: 2,
				json_schema: SHORT_SCHEMA,
				denied_actions: [{ action: "command", display_name: "Bash" }],
			}),
		),
	}),
	error: (error: string, stderr: string, exit = 1): Replay => ({
		stdout: json(
			wrapper({
				status: "ERROR",
				response: "",
				error,
				num_turns: 0,
				finished_reason: "error",
			}),
		),
		stderr,
		exit,
	}),
};

const BAD_MODEL_LINE =
	'invalid model selection (--model "nonexistent-odin-test-model" --effort ""): model nonexistent-odin-test-model is not recognized as a known model or custom model in settings';
const BAD_MODEL = `${BAD_MODEL_LINE}\nAvailable models:\n  Model A (High)\n  Model B (Low)`;
const UNAUTHENTICATED_STDERR = [
	"Authentication required. Please visit the URL to log in:",
	"  https://accounts.example.invalid/o/oauth2/auth?redacted",
	"",
	"Waiting for authentication (timeout 60s)...",
	"Or, paste the authorization code here and press Enter:",
	"Error: authentication timed out.",
	"error: authentication failed or timed out",
	"",
].join("\n");

/** `odin cross run --role review` with the fake replaying `replay`. */
const replayRun = (replay: Replay) => {
	const r = crossRepo();
	const file = join(r.io, "replay.json");
	writeFileSync(file, JSON.stringify(replay));
	const extra = { FAKE_AGY_MODE: "replay", FAKE_AGY_REPLAY: file };
	const args = [
		"run",
		"--role",
		"review",
		"--packet",
		r.files.packet,
		"--rev",
		r.rev,
		"--driver",
		"agy",
	];
	const raw = runOdin(["cross", ...args], r.dir, r.env(extra));
	const { status, env: envelope } = callCross(args, r.dir, r.env(extra));
	return { r, status, envelope, raw: `${raw.stdout}${raw.stderr}` };
};

describe("agy 1.5.18 SUCCESS wrappers", () => {
	it(
		"a-success: structured_output is the answer, normalised",
		() => {
			const { status, envelope, raw } = replayRun(
				CAPTURES.success({ findings: [finding("F1")] }),
			);
			expect(status).toBe(0);
			expect(envelope.verdict).toBe("acceptable");
			expect(envelope.data).toMatchObject({
				driver: "agy",
				findings: [{ ...finding("F1"), ingest_status: "ok" }],
			});
			expect(raw).not.toContain(RESPONSE_MARK);
		},
		TEST_TIMEOUT,
	);

	it(
		"d-plan-write: plan-mode chatter with paths in response is never shown; structured_output stands",
		() => {
			const { envelope, raw } = replayRun(CAPTURES.planWrite({ findings: [] }));
			expect(envelope.verdict).toBe("acceptable");
			expect(envelope.data).toMatchObject({ findings: [] });
			expect(raw).not.toContain(RESPONSE_MARK);
			expect(raw).not.toContain(".gemini");
		},
		TEST_TIMEOUT,
	);

	it(
		"b-denied: no structured_output is broken, naming the denied tools and the turns, never response",
		() => {
			const { status, envelope, raw } = replayRun(CAPTURES.denied());
			expect(status).toBe(2);
			expect(envelope.verdict).toBe("broken");
			expect(envelope.summary).toBe(
				"agy gave no structured answer; denied tools: command (Bash); num_turns: 2",
			);
			expect(raw).not.toContain(RESPONSE_MARK);
		},
		TEST_TIMEOUT,
	);

	it(
		"a structured_output needs a SUCCESS status: an ERROR wrapper that has one is no answer",
		() => {
			const replay = CAPTURES.error("model stopped early", "", 0);
			const value = JSON.parse(replay.stdout) as Record<string, unknown>;
			const { status, envelope } = replayRun({
				stdout: json({ ...value, structured_output: { findings: [] } }),
			});
			expect(status).toBe(2);
			expect(envelope.summary).toBe("agy failed (exit 0): model stopped early");
		},
		TEST_TIMEOUT,
	);

	it(
		"a JSON answer in response alone is never the answer",
		() => {
			const replay = CAPTURES.denied();
			const value = JSON.parse(replay.stdout) as Record<string, unknown>;
			const { envelope } = replayRun({
				stdout: json({
					...value,
					response: '{"findings":[]}\n',
					denied_actions: [],
				}),
			});
			expect(envelope.verdict).toBe("broken");
			expect(envelope.summary).toBe(
				"agy gave no structured answer; num_turns: 2",
			);
		},
		TEST_TIMEOUT,
	);
});

describe("agy 1.5.18 ERROR wrappers", () => {
	it(
		"c-unauthenticated: the captured sign-in failure is unavailable, pointing to the T3 path",
		() => {
			const { status, envelope } = replayRun(
				CAPTURES.error(
					"authentication failed or timed out",
					UNAUTHENTICATED_STDERR,
				),
			);
			expect(status).toBe(0);
			expect(envelope.verdict).toBe("uncertain");
			expect(envelope.summary).toBe(
				`unavailable: agy: sign-in, quota or billing failure (exit 1); ${T3_POINTER}`,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"an ERROR wrapper at exit 0 is still classified from its error text (X14)",
		() => {
			const { envelope } = replayRun(
				CAPTURES.error("authentication failed or timed out", "", 0),
			);
			expect(envelope.verdict).toBe("uncertain");
			expect(envelope.summary).toMatch(
				/^unavailable: agy: sign-in, quota or billing failure \(exit 0\)/,
			);
		},
		TEST_TIMEOUT,
	);

	it(
		"c-bad-model: broken with the first line of error only",
		() => {
			const { status, envelope } = replayRun(
				CAPTURES.error(BAD_MODEL, `error: ${BAD_MODEL}\n`),
			);
			expect(status).toBe(2);
			expect(envelope.verdict).toBe("broken");
			expect(envelope.summary).toBe(`agy failed (exit 1): ${BAD_MODEL_LINE}`);
		},
		TEST_TIMEOUT,
	);

	it(
		"the error text shown has the home folder redacted and is capped at 200 characters",
		() => {
			const home = homedir();
			const inHome = replayRun(
				CAPTURES.error(
					`cannot read ${join(home, "proj", "cfg.json")}\nnext`,
					"",
				),
			);
			expect(inHome.envelope.summary).toBe(
				`agy failed (exit 1): cannot read ${join("~", "proj", "cfg.json")}`,
			);
			expect(inHome.raw).not.toContain(home);
			const long = replayRun(CAPTURES.error("x".repeat(500), ""));
			expect(long.envelope.summary).toBe(
				`agy failed (exit 1): ${"x".repeat(200)}`,
			);
		},
		TEST_TIMEOUT,
	);
});

describe("output that is no agy 1.5.18 wrapper", () => {
	it.each([
		["text", "I looked at the code and it is fine.\n", "not JSON"],
		["an array", "[1]\n", "not a JSON object"],
		[
			"the old result shape",
			json({ type: "result", is_error: false, result: '{"findings":[]}' }),
			"no SUCCESS or ERROR status; keys: type, is_error, result",
		],
		[
			"an unknown status",
			json({ status: "DONE", response: "VALUE-MARK" }),
			"no SUCCESS or ERROR status; keys: status, response",
		],
	])(
		"%s is broken, naming its keys and never a value",
		(_, stdout, why) => {
			const { status, envelope, raw } = replayRun({ stdout });
			expect(status).toBe(2);
			expect(envelope.verdict).toBe("broken");
			expect(envelope.summary).toBe(
				`agy output is not the documented JSON wrapper (${why})`,
			);
			expect(raw).not.toContain("VALUE-MARK");
		},
		TEST_TIMEOUT,
	);
});
