// run-host.ts: starts the sessions of `odin run`, and reads what they print. A session is
// one conversation of Claude Code, under an id chosen here; a turn of it is one call of
//   claude -p (--session-id | --resume) <id> --output-format stream-json ...
// behind run-launch.ts, with the skill call, or the developer's answer, on its stdin.
// Nobody sees a session's own window, so nothing in it may wait for one:
//   --permission-prompts none   what would ask for permission is refused at once;
//   AskUserQuestion             is taken away. ASKING tells the session to end its turn
//                               with the question, which `odin run` then shows;
//   git push, gh pr create/merge   are refused: `odin run` never does them;
//   ODIN_RUN=1                  tells Odin's approval hook not to ask
//                               (hooks/approve-outward-actions.mjs), and `odin run` not
//                               to start inside a session of its own.
//
// Importable: Host, Turn, Stream, Event, QUESTION, isRunning.

import { spawnSync } from "node:child_process";
import {
	closeSync,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { Stopped } from "./run-step.ts";

/** One turn of a session: its first one is 1. */
export type Turn = { readonly id: string; readonly turn: number };

/** What starts the line that holds a session's questions. */
export const QUESTION = "ODIN-QUESTION";

const ASKING = [
	"This session was started by odin run. Nobody sees its window, so never wait for an answer in it.",
	"When a skill tells you to ask the developer, or to use AskUserQuestion, finish what does not depend on the answer, then end your turn with the question as the last line, alone on that line:",
	`${QUESTION} {"questions":[{"question":"...","header":"...","multiSelect":false,"options":[{"label":"...","description":"..."}]}]}`,
	"The JSON is the input of AskUserQuestion, on one line. odin run shows it to the developer, and the answer comes as your next message.",
	"The next command that a closing message names is no question: odin run starts it.",
	"Never answer for the developer, and never end your turn with a question in any other form.",
	"A command that needs a permission is refused at once: find another way, or say in your last message what you could not do and why.",
].join(" ");

const REFUSED_TOOLS = [
	"AskUserQuestion",
	...["git push", "gh pr create", "gh pr merge"].flatMap((command) => [
		`Bash(${command} *)`,
		`PowerShell(${command} *)`,
	]),
];

const argsOf = ({ id, turn }: Turn, name: string): readonly string[] => [
	"-p",
	...(turn === 1 ? ["--session-id", id, "--name", name] : ["--resume", id]),
	"--output-format",
	"stream-json",
	"--verbose",
	"--permission-prompts",
	"none",
	"--append-system-prompt",
	ASKING,
	"--disallowedTools",
	...REFUSED_TOOLS,
];

const LAUNCHER = fileURLToPath(new URL("./run-launch.ts", import.meta.url));

type HostAt = {
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	/** The folder for the turns' files. */
	readonly dir: string;
};

export class Host {
	readonly #at: HostAt;

	constructor(at: HostAt) {
		this.#at = at;
	}

	/** The path of a turn's files, without their endings (run-launch.ts). */
	base({ id, turn }: Turn): string {
		return join(this.#at.dir, `${id}.${turn}`);
	}

	/** Starts a turn with `prompt`. It goes on when this process ends. */
	start(
		turn: Turn,
		{ name, prompt }: { readonly name: string; readonly prompt: string },
	): void {
		const { cwd, env, dir } = this.#at;
		mkdirSync(dir, { recursive: true });
		const base = this.base(turn);
		const call = { args: argsOf(turn, name), prompt, cwd };
		writeFileSync(`${base}.json`, JSON.stringify(call));
		const { status, error } = spawnSync(
			process.execPath,
			[LAUNCHER, "start", base],
			{
				cwd,
				env: { ...env, ODIN_RUN: "1" },
				stdio: "ignore",
				windowsHide: true,
			},
		);
		if (status !== 0)
			throw new Stopped(
				`could not start a session: ${error?.message ?? `exit ${status}`}`,
			);
	}

	/** What the turn printed on stderr, its last part, on one line. */
	errors(turn: Turn): string {
		const file = `${this.base(turn)}.err`;
		return existsSync(file)
			? plain(readFileSync(file, "utf-8")).slice(-400)
			: "";
	}
}

/** `text` on one line, without control characters: it is printed on a terminal. */
export const plain = (text: string): string =>
	stripVTControlCharacters(text).replace(/\s+/g, " ").trim();

/** One line a turn printed. Its fields are Claude Code's, so none is taken as given. */
export type Event = { readonly [field: string]: unknown };

const eventOf = (line: string): Event => {
	try {
		return Object(JSON.parse(line)) as Event;
	} catch {
		return {};
	}
};

/** The events of a turn as they come: each read gives the new ones. */
export class Stream {
	readonly #file: string;
	#at = 0;
	#rest: Buffer = Buffer.alloc(0);

	constructor(base: string) {
		this.#file = `${base}.jsonl`;
	}

	/** When the turn last printed (ms); null before it printed anything. */
	get changedAt(): number | null {
		return statSync(this.#file, { throwIfNoEntry: false })?.mtimeMs ?? null;
	}

	#newBytes(): Buffer {
		if (!existsSync(this.#file)) return Buffer.alloc(0);
		const fd = openSync(this.#file, "r");
		try {
			const bytes = Buffer.alloc(Math.max(0, fstatSync(fd).size - this.#at));
			const count = readSync(fd, bytes, 0, bytes.length, this.#at);
			this.#at += count;
			return bytes.subarray(0, count);
		} finally {
			closeSync(fd);
		}
	}

	read(): readonly Event[] {
		const bytes = Buffer.concat([this.#rest, this.#newBytes()]);
		const end = bytes.lastIndexOf("\n") + 1;
		this.#rest = bytes.subarray(end);
		return bytes
			.subarray(0, end)
			.toString("utf-8")
			.split("\n")
			.filter((line) => line.trim() !== "")
			.map(eventOf);
	}
}

/** True when the process `pid`, which ran at `since` (ms), still does. */
export const isRunning = (pid: number, since: number): boolean => {
	if (since < Date.now() - uptime() * 1000) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
};
