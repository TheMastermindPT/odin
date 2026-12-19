// run-host.ts: starts the sessions of `odin run`, and reads what they print. A session is
// one conversation of Claude Code, under an id chosen here; a turn of it is one call of
//   claude -p (--session-id | --resume) <id> --output-format stream-json ...
// behind run-launch.ts, with the skill call, or the developer's answer, on its stdin.
// Nobody sees a session's own window, so nothing in it may wait for one:
//   --permission-prompts none   what would ask for permission is refused at once;
//   AskUserQuestion             is taken away. ASKING tells the session to end its turn
//                               with the question, which `odin run` then shows;
//   OUTWARD, GitHub's MCP tools    are refused in their common forms: a session has no
//                               reason to push or to write on GitHub. No boundary;
//   ODIN_RUN=1                  tells Odin's approval hook not to ask
//                               (hooks/approve-outward-actions.mjs), and `odin run` not
//                               to start inside a session of its own.
//
// Importable: Host, Turn, Stream, Event, isRunning.

import { spawnSync } from "node:child_process";
import {
	closeSync,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { uptime } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";
import { QUESTION } from "./run-question.ts";
import { plain } from "./run-show.ts";
import { Stopped } from "./run-step.ts";

/** One turn of a session: its first one is 1. */
export type Turn = { readonly id: string; readonly turn: number };

const ASKING = [
	"This session was started by odin run. Nobody sees its window, so never wait in it for the developer.",
	"When a skill tells you to ask the developer, or to use AskUserQuestion, finish what does not depend on the answer, then end your turn with the question as the last line, alone on that line:",
	`${QUESTION} {"questions":[{"question":"...","header":"...","multiSelect":false,"options":[{"label":"...","description":"..."}]}]}`,
	"The JSON is the input of AskUserQuestion, on one line: one to four questions, each with a header of at most 12 characters and two to four options. Each question must be clear on its own. odin run shows it to the developer, and the answer comes as your next message.",
	"The next command that a closing message names is no question: odin run starts it.",
	"Never answer for the developer, and never end your turn with a question in any other form.",
	"When the project gives a question to another agent, such as a tech lead, ask that session yourself with SendMessage (ListAgents names it), and wait for its answer with short foreground sleeps, for ten minutes at most: after your turn ends no answer can reach you. Its answer is never the developer's approval. When there is no such session, your message is held, or no answer comes, ask the developer as above and say whom the question was for.",
	"A command that needs a permission is refused at once: find another way, or say in your last message what you could not do and why.",
	"Stop every background command you started before you end your turn.",
].join(" ");

/** The common ways to push, or to change something on GitHub. */
const OUTWARD = [
	"git push",
	"git -C * push",
	"git -c * push",
	...["create", "merge", "review", "comment", "edit", "close", "ready"].map(
		(verb) => `gh pr ${verb}`,
	),
	...["-f", "-F", "--field", "--raw-field", "--input", "-X", "--method"].map(
		(flag) => `gh api * ${flag}`,
	),
];

const REFUSED_TOOLS = [
	"AskUserQuestion",
	"mcp__github",
	"mcp__plugin_github_github",
	...OUTWARD.flatMap((command) => [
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

const LIST_MS = 60_000;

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
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const base = this.base(turn);
		const call = { args: argsOf(turn, name), prompt, cwd };
		writeFileSync(`${base}.json`, JSON.stringify(call), { mode: 0o600 });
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

	/** Takes the place of a turn that printed nothing yet, so that it can no longer start
	    (run-launch.ts needs the file to be new); false when it has started. */
	claim(turn: Turn): boolean {
		try {
			writeFileSync(`${this.base(turn)}.jsonl`, "", { flag: "wx" });
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
			throw error;
		}
	}

	/** Deletes the files of a turn that is noted as ended: they hold its whole output.
	    Claude Code keeps the conversation itself. */
	forget(turn: Turn): void {
		for (const end of ["json", "jsonl", "err"])
			rmSync(`${this.base(turn)}.${end}`, {
				force: true,
				recursive: true,
				maxRetries: 10,
			});
	}

	/** Whether Claude Code lists the session among those that run; null when it does not
	    say. */
	isAtWork({ id }: Turn): boolean | null {
		const { cwd, env } = this.#at;
		const { status, stdout } = spawnToolSync("claude", ["agents", "--json"], {
			cwd,
			env,
			encoding: "utf-8",
			timeout: LIST_MS,
			windowsHide: true,
		});
		try {
			const rows: unknown = JSON.parse(stdout);
			if (status !== 0 || !Array.isArray(rows)) return null;
			return rows.some((row) => Object(row).sessionId === id);
		} catch {
			return null;
		}
	}

	/** What the turn printed on stderr, its last part, on one line. */
	errors(turn: Turn): string {
		const file = `${this.base(turn)}.err`;
		return existsSync(file)
			? plain(readFileSync(file, "utf-8")).slice(-400)
			: "";
	}
}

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
