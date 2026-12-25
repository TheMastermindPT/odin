// tests/helpers/fake-claude.mjs: a stand-in for the `claude` program, so no test of
// `odin run` starts the real one. `fakeClaude(dir)` writes a `claude` command into `dir`
// and gives the environment that finds it first on PATH. It answers the calls
// src/run-host.ts makes, in the shapes the real program printed:
//   claude -p (--session-id | --resume) <id> --output-format stream-json ...
//   claude agents --json   the sessions of its calls that still run, or `agents.txt`
//   claude -p --output-format stream-json ... with no session and `/usage` on stdin
//                          (src/run-week-file.ts): what `usage` was given, kept apart in
//                          `usage-calls.jsonl`
// the first with the prompt on stdin, and fails on any other. A call is kept in `calls.jsonl`, with its
// priority and the worker limits it was given, then
// the fake works until the test tells it what to print (`print`) and how to end (`end`,
// `limit` for the usage limit as Claude Code reports it, `stop`). Like the real one it
// leaves a transcript of each session in its config folder (`transcripts`).
// The launcher of a session may outlive its test, whose folder is deleted with the fake in
// it. So a second `claude` comes right behind it on PATH, before any real one: a guard in
// a folder that no test deletes, which only fails and says why. The folders of the real
// one stay on PATH behind it, since they may hold git too.

import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

const PROGRAM = `import { getPriority } from "node:os";
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
if (args.join(" ") === "agents --json") {
	const broken = join(here, "agents.txt");
	if (existsSync(broken)) { process.stdout.write(readFileSync(broken, "utf-8")); process.exit(0); }
	const isAlive = ({ pid }) => { try { process.kill(pid, 0); return true; } catch { return false; } };
	const kept = join(here, "calls.jsonl");
	const all = existsSync(kept) ? readFileSync(kept, "utf-8").trim().split("\\n").map((line) => JSON.parse(line)) : [];
	process.stdout.write(JSON.stringify(all.filter(isAlive).map(({ id, pid }) => ({ sessionId: id, pid }))));
	process.exit(0);
}
const at = (flag) => args[args.indexOf(flag) + 1];
if (args[0] !== "-p" || at("--output-format") !== "stream-json") {
	process.stderr.write("fake claude: unexpected call " + JSON.stringify(args) + "\\n");
	process.exit(1);
}
if (!args.includes("--resume") && !args.includes("--session-id")) {
	const prompt = readFileSync(0, "utf-8");
	if (prompt !== "/usage") {
		process.stderr.write("fake claude: a question that costs: " + JSON.stringify(prompt) + "\\n");
		process.exit(1);
	}
	appendFileSync(join(here, "usage-calls.jsonl"), JSON.stringify({ args, mark: process.env.ODIN_RUN }) + "\\n");
	const told = join(here, "usage.jsonl");
	if (existsSync(told)) process.stdout.write(readFileSync(told, "utf-8"));
	process.exit(0);
}
const turn = args.includes("--resume") ? "--resume" : "--session-id";
const file = "--append-system-prompt-file";
appendFileSync(join(here, "calls.jsonl"), JSON.stringify({
	args, turn, system: args.includes(file) ? readFileSync(at(file), "utf-8") : at("--append-system-prompt"), id: at(turn), cwd: process.cwd(), mark: process.env.ODIN_RUN, priority: getPriority(),
	load: { pytest: process.env.PYTEST_XDIST_AUTO_NUM_WORKERS ?? null, vitest: process.env.VITEST_MAX_WORKERS ?? null },
	prompt: readFileSync(0, "utf-8"), pid: process.pid,
}) + "\\n");
const kept = join(process.env.CLAUDE_CONFIG_DIR, "projects", "here");
mkdirSync(kept, { recursive: true });
appendFileSync(join(kept, at(turn) + ".jsonl"), "{}\\n");
const wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
const until = Date.now() + 120_000;
while (Date.now() < until) {
	const file = join(here, "told.json");
	if (!existsSync(file)) { wait(); continue; }
	let told;
	try { told = JSON.parse(readFileSync(file, "utf-8")); unlinkSync(file); } catch { wait(); continue; }
	for (const line of told.lines) process.stdout.write((typeof line === "string" ? line : JSON.stringify(line)) + "\\n");
	if (told.stderr) process.stderr.write(told.stderr);
	if (told.status !== undefined) process.exit(told.status);
}
process.exit(9);
`;

/** A message of the main conversation, or of the subagent `sub`. */
export const said = (part, sub = null) => ({
	type: "assistant",
	parent_tool_use_id: sub,
	message: { content: [part] },
});
export const text = (words, sub) => said({ type: "text", text: words }, sub);
export const tool = (name, input) => said({ type: "tool_use", name, input });
/** An error of Claude Code's own, printed as a message of the model. */
export const synthetic = (words, error = "rate_limit") => ({
	type: "assistant",
	message: { model: "<synthetic>", content: [{ type: "text", text: words }] },
	error,
});
export const result = (words, fields = {}) => ({
	type: "result",
	subtype: "success",
	is_error: false,
	result: words,
	...fields,
});

/** The line that carries the answer to `/usage`, as Claude Code 2.1.356 gave it: `percent`
    of the week used, which resets at `resetsAt` (ms). */
export const usageReport = (percent, resetsAt) => {
	const row = (kind, group, used, at) => ({
		kind,
		group,
		percent: used,
		resets_at: new Date(at).toISOString(),
		scope: null,
		severity: "normal",
		is_active: kind === "session",
	});
	const { message } = synthetic("Current week (all models)");
	return {
		type: "assistant",
		message,
		usage_report: {
			session: { total_cost_usd: 0 },
			rate_limits: {
				limits: [
					row("session", "session", 99, Date.now() + 3_600_000),
					row("weekly_all", "weekly", percent, resetsAt),
					{
						...row("weekly_scoped", "weekly", 100, resetsAt),
						scope: { model: { display_name: "Opus" } },
					},
				],
				extra_usage: null,
			},
		},
	};
};

/** The event a session prints on its own, as in a real run: `utilization` (0 to 1) of the
    week, which resets at `resetsAt` (ms). */
export const rateLimitEvent = (utilization, resetsAt) => ({
	type: "rate_limit_event",
	rate_limit_info: {
		status: "allowed",
		resetsAt: Math.round(Date.now() / 1000) + 3_600,
		unifiedWindows: {
			five_hour: {
				status: "allowed",
				utilization: 0.99,
				resetsAt: Math.round(Date.now() / 1000) + 3_600,
			},
			seven_day: {
				status: "allowed",
				utilization,
				resetsAt: Math.round(resetsAt / 1000),
			},
		},
	},
});

const pause = () =>
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);

const GONE =
	"the stand-in for claude is gone (its test ended), and the real one is never started";
const GUARD = {
	"claude.cmd": `@echo ${GONE.replace(/[()]/g, "^$&")} 1>&2\r\n@exit /b 97\r\n`,
	claude: `#!/bin/sh\necho "${GONE}" >&2\nexit 97\n`,
};

/** The folder of the guard (see the header), the same for every test and never deleted.
    Each file comes whole, by a rename: other test processes may use it already. */
const guardFolder = () => {
	const folder = join(tmpdir(), "odin-tests-no-claude");
	mkdirSync(folder, { recursive: true });
	for (const [name, script] of Object.entries(GUARD)) {
		const file = join(folder, name);
		if (existsSync(file) && readFileSync(file, "utf-8") === script) continue;
		const part = `${file}.${process.pid}`;
		writeFileSync(part, script);
		chmodSync(part, 0o755);
		renameSync(part, file);
	}
	return folder;
};

/** Writes the fake into `dir`; see the header. */
export const fakeClaude = (dir) => {
	mkdirSync(dir, { recursive: true });
	const at = (name) => join(dir, name);
	writeFileSync(at("program.mjs"), PROGRAM);
	const run = `"${process.execPath}" "${at("program.mjs")}"`;
	writeFileSync(at("claude.cmd"), `@${run} %*\r\n`);
	writeFileSync(at("claude"), `#!/bin/sh\nexec ${run} "$@"\n`);
	chmodSync(at("claude"), 0o755);

	/** Waits until `isSo` holds. */
	const until = (isSo, what) => {
		const end = Date.now() + 60_000;
		while (!isSo()) {
			if (Date.now() > end) throw new Error(`the fake claude: ${what}`);
			pause();
		}
	};
	const tell = (told) => {
		until(() => !existsSync(at("told.json")), "it does not listen");
		writeFileSync(at("next.json"), JSON.stringify({ lines: [], ...told }));
		renameSync(at("next.json"), at("told.json"));
		until(
			() => !existsSync(at("told.json")),
			"it did not take what it was told",
		);
	};
	// What follows the last line end is a call that is still being written.
	const calls = () =>
		existsSync(at("calls.jsonl"))
			? readFileSync(at("calls.jsonl"), "utf-8")
					.split("\n")
					.slice(0, -1)
					.map((line) => JSON.parse(line))
			: [];

	const { PATH, Path, ODIN_RUN: _, ...rest } = process.env;
	const home = at("home");
	return {
		env: {
			...rest,
			PATH: [dir, guardFolder(), PATH ?? Path].join(delimiter),
			CLAUDE_CONFIG_DIR: home,
		},
		/** A PATH with no `claude` at all: a folder that is not there. */
		noClaude: at("none"),
		/** The folder that holds a folder of transcripts per project. */
		transcripts: join(home, "projects"),
		/** What `/usage` prints from now on: these events; nothing before that. */
		usage: (...lines) =>
			writeFileSync(
				at("usage.jsonl"),
				lines.map((line) => `${JSON.stringify(line)}\n`).join(""),
			),
		/** Every time `/usage` was asked. */
		usageCalls: () =>
			existsSync(at("usage-calls.jsonl"))
				? readFileSync(at("usage-calls.jsonl"), "utf-8")
						.trim()
						.split("\n")
						.map((line) => JSON.parse(line))
				: [],
		/** Every call so far: arguments, session, prompt, folder and run mark. */
		calls,
		/** Waits for the nth call. */
		called: (n) => until(() => calls().length >= n, `no call ${n}`),
		/** Prints these events, and works on. */
		print: (...lines) => tell({ lines }),
		/** Ends the turn well, with these last words and result fields (`usage`). */
		end: (words = "Done.", fields = {}) =>
			tell({ lines: [result(words, fields)], status: 0 }),
		/** Ends it as Claude Code does at the usage limit, with its message `words`. */
		limit: (words, fields = {}) =>
			tell({
				lines: [synthetic(words), result(words, { is_error: true, ...fields })],
				status: 1,
			}),
		/** Ends it any other way. */
		stop: (told) => tell({ status: 1, ...told }),
	};
};
