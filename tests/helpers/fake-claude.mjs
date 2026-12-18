// tests/helpers/fake-claude.mjs: a stand-in for the `claude` program, so no test of
// `odin run` starts the real one. `fakeClaude(dir)` writes a `claude` command into `dir`
// and gives the environment that finds it first on PATH. It answers the two calls
// src/run-host.ts makes, in the shapes the Claude Code docs give:
//   claude --bg --name <name> <prompt>   prints `backgrounded · <id> · <name>`
//   claude agents --json --all           prints the sessions as a JSON array
// and fails on any other. Its state is `state.json` beside it, which a test changes
// through `set`, `drop` and `answer`; every call is kept in `calls.jsonl`.

import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { delimiter, join } from "node:path";

const PROGRAM = `import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
const here = dirname(fileURLToPath(import.meta.url));
const file = join(here, "state.json");
const state = JSON.parse(readFileSync(file, "utf-8"));
const args = process.argv.slice(2);
appendFileSync(join(here, "calls.jsonl"), JSON.stringify({ args, cwd: process.cwd() }) + "\\n");
const fail = (text) => { process.stderr.write(text + "\\n"); process.exit(1); };
if (args.join(" ") === "agents --json --all")
	process.stdout.write(state.raw ?? JSON.stringify(state.sessions));
else if (args[0] === "--bg" && args[1] === "--name" && args.length === 4) {
	if (state.refuse) fail(state.refuse);
	const n = state.sessions.length + 1;
	const id = "aaaa000" + n;
	state.sessions.push({ id, sessionId: "session-" + n, name: args[2], cwd: process.cwd(),
		kind: "background", startedAt: Date.now(), pid: 1, state: "working", status: "busy" });
	writeFileSync(file, JSON.stringify(state));
	process.stdout.write("Starting background service…\\n" +
		(state.said ?? "backgrounded · " + id + " · " + args[2]) + "\\n  claude attach " + id + "\\n");
} else fail("fake claude: unexpected call " + JSON.stringify(args));
`;

/** Writes the fake into `dir`; see the header. */
export const fakeClaude = (dir) => {
	mkdirSync(dir, { recursive: true });
	const at = (name) => join(dir, name);
	writeFileSync(at("program.mjs"), PROGRAM);
	const run = `"${process.execPath}" "${at("program.mjs")}"`;
	writeFileSync(at("claude.cmd"), `@${run} %*\r\n`);
	writeFileSync(at("claude"), `#!/bin/sh\nexec ${run} "$@"\n`);
	chmodSync(at("claude"), 0o755);

	const read = () => JSON.parse(readFileSync(at("state.json"), "utf-8"));
	const change = (patch) =>
		writeFileSync(at("state.json"), JSON.stringify({ ...read(), ...patch }));
	writeFileSync(at("state.json"), JSON.stringify({ sessions: [] }));

	const { PATH, Path, ...rest } = process.env;
	return {
		env: { ...rest, PATH: [dir, PATH ?? Path].join(delimiter) },
		/** Every call so far: its arguments and folder. */
		calls: () =>
			existsSync(at("calls.jsonl"))
				? readFileSync(at("calls.jsonl"), "utf-8")
						.trim()
						.split("\n")
						.map((line) => JSON.parse(line))
				: [],
		sessions: () => read().sessions,
		/** Lays `fields` over the newest session; an undefined one is taken away. */
		set: (fields) => {
			const { sessions } = read();
			sessions.push({ ...sessions.pop(), ...fields });
			change({ sessions });
		},
		/** Forgets every session. */
		drop: () => change({ sessions: [] }),
		/** Lays `fields` over how it answers: `refuse`, `raw`, `said`. */
		answer: change,
	};
};

export const DONE = { state: "done", status: "idle", waitingFor: undefined };
export const WORKING = {
	state: "working",
	status: "busy",
	waitingFor: undefined,
};
export const BLOCKED = {
	state: "blocked",
	status: "waiting",
	waitingFor: "input needed",
};
