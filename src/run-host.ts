// run-host.ts: starts the sessions of `odin run`, and reads what they print. A session is
// one conversation of Claude Code, under an id chosen here; a turn of it is one call of
//   claude -p (--session-id | --resume) <id> --output-format stream-json ...
// behind run-launch.ts, with the skill call, or the developer's answer, on its stdin.
// Nobody sees a session's own window, so nothing in it may wait for one:
//   --permission-prompts none   what would ask for permission is refused at once;
//   AskUserQuestion             is taken away. askingText tells the session to end its turn
//                               with the question, which `odin run` then shows;
//   OUTWARD, GitHub's MCP tools    are refused in their common forms: a session has no
//                               reason to push or to write on GitHub. No boundary;
//   ODIN_RUN=1                  tells Odin's approval hook not to ask
//                               (hooks/approve-outward-actions.mjs), and `odin run` not
//                               to start inside a session of its own;
//   ODIN_RUN_NIGHT=1            the turn began in the night (night-own.mjs); empty by day.
//
// Importable: Host, sessionsAt, openSessions, Turn, Stream, Event, isRunning.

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
import { isPidAlive } from "./process-alive.ts";
import { QUESTION_MAX } from "./question-size.ts";
import type { Lead } from "./run-lead.ts";
import { QUESTION } from "./run-question.ts";
import { plain } from "./run-show.ts";
import { Stopped } from "./run-step.ts";

/** One turn of a session: its first one is 1. */
export type Turn = { readonly id: string; readonly turn: number };

/** When a session asks. At night only what the rules of the night leave to the developer
    is a question, so the words of the day would say the opposite of them. */
const WHEN = {
	day: "When a skill tells you to ask the developer, or to use AskUserQuestion, finish what does not depend on the answer, then end your turn with the question as the last line, alone on that line:",
	night:
		"The rules of the night below say what you settle yourself where a skill tells you to ask the developer. For what they leave to the developer, finish what does not depend on the answer, then end your turn with the question as the last line, alone on that line:",
};
const NEVER = {
	day: "Never answer for the developer, and never end your turn with a question in any other form.",
	night:
		"Never end your turn with a question in any other form, and never say that the developer chose what you took.",
};

export const askingText = (at: keyof typeof WHEN): readonly string[] => [
	"This session was started by odin run. Nobody sees its window, so never wait in it for the developer.",
	WHEN[at],
	`${QUESTION} {"questions":[{"question":"...","header":"...","multiSelect":false,"options":[{"label":"...","description":"..."}]}]}`,
	`The JSON is the input of AskUserQuestion, on one line: one to four questions, each with a header of at most 12 characters, a text of at most ${QUESTION_MAX} characters and two to four options.`,
	"Say what does not fit in the words before the question, and in the question that it is there. Each question must be clear on its own. odin run shows it to the developer, and the answer comes as your next message.",
	"The next command that a closing message names is no question: odin run starts it.",
	NEVER[at],
	"A command that needs a permission is refused at once: find another way, or say in your last message what you could not do and why.",
	"Stop every background command you started before you end your turn.",
];

/** What a session does when no tech lead answers. */
const WITHOUT_LEAD = {
	day: "ask the developer as above and say that the question was for the tech lead",
	night:
		"settle it by the rules of the night, and say in your last message that the question was for the tech lead",
};

/** What a session is told about a question that is not the developer's. */
const askLead = (lead: Lead, at: keyof typeof WHEN): string =>
	"name" in lead
		? `The tech lead of this project is the open session named "${lead.name}". A question that the project gives to the tech lead goes to that session, with SendMessage, before your turn ends: wait for the answer with short foreground sleeps, for ten minutes at most, since none can reach you later. The answer is never the developer's approval. In your last message say what you asked and what was answered. When your message is held, or no answer comes, ${WITHOUT_LEAD[at]}.`
		: `No tech lead's session can be asked now (${lead.why}): for what the project gives to the tech lead, ${WITHOUT_LEAD[at]}.`;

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
	...["-XP", "-XD", "--method=", "--field=", "--raw-field=", "--input="].map(
		(flag) => `gh api * ${flag}`,
	),
];

/** A trailing ` *` matches the bare command only when it is a rule's one wildcard. */
const rulesOf = (command: string): readonly string[] => {
	if (command.endsWith("=") || /-X[PD]$/.test(command)) return [`${command}*`];
	return command.includes("*") ? [command, `${command} *`] : [`${command} *`];
};

const REFUSED_TOOLS = [
	"AskUserQuestion",
	"mcp__github",
	"mcp__plugin_github_github",
	...OUTWARD.flatMap(rulesOf).flatMap((rule) => [
		`Bash(${rule})`,
		`PowerShell(${rule})`,
	]),
];

type Start = {
	readonly name: string;
	readonly prompt: string;
	readonly lead: Lead;
	/** The language to speak to the developer in, or null when none was given. */
	readonly language: string | null;
	/** The rules of the night while it is on (run-night.ts), or null by day. */
	readonly night?: string | null;
	/** Whether the turn begins in the night: its calls then say so (night-own.mjs). */
	readonly isNight?: boolean;
	/** The variables that keep its load low (run-load.ts). */
	readonly load: { readonly [name: string]: string };
};

const speakIn = (language: string): string =>
	`The developer's language is ${language}: write every question, with its header, labels and descriptions, and every message to the developer in it. Of a question that Odin prints in \`data.question\` keep its header, the order of its options and the number of each, since an answer counts by them. Only the question of \`odin accept --unproven\` keeps its text and its labels word for word, untranslated: say what they mean in a message before it. Code, documents and commit messages stay as the project has them, and so does the word ${QUESTION}.`;

/** What every turn of a session is told besides its prompt. */
const tellAll = ({ lead, language, night = null, isNight }: Start): string => {
	const at = isNight === true ? "night" : "day";
	return [
		...askingText(at),
		askLead(lead, at),
		...(language === null ? [] : [speakIn(language)]),
		...(night === null ? [] : [night]),
	].join(" ");
};

/** How the session is told all that. At night it is longer than the command line that a
    `claude.cmd` can take on Windows (spawn-tool.mjs), so it goes as the file `told`. */
const tellWith = (as: Start, told: string): readonly string[] =>
	(as.night ?? null) === null
		? ["--append-system-prompt", tellAll(as)]
		: ["--append-system-prompt-file", told];

const argsOf = (
	{ id, turn }: Turn,
	as: Start,
	told: string,
): readonly string[] => [
	"-p",
	...(turn === 1 ? ["--session-id", id, "--name", as.name] : ["--resume", id]),
	"--output-format",
	"stream-json",
	"--verbose",
	"--permission-prompts",
	"none",
	...tellWith(as, told),
	"--disallowedTools",
	...REFUSED_TOOLS,
];

/** A session that goes on keeps the system prompt it started with, so what it must know
    now comes with the message too. */
const promptOf = ({ turn }: Turn, as: Start): string =>
	turn === 1 ? as.prompt : `${as.prompt}\n\n${tellAll(as)}`;

const LIST_MS = 60_000;

const LAUNCHER = fileURLToPath(new URL("./run-launch.ts", import.meta.url));

type HostAt = {
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	/** The folder for the turns' files. */
	readonly dir: string;
};

/** The rows of `claude agents --json`; null when it does not say. */
export const sessionsAt = ({
	cwd,
	env,
}: Pick<HostAt, "cwd" | "env">): readonly unknown[] | null => {
	const { status, stdout } = spawnToolSync("claude", ["agents", "--json"], {
		cwd,
		env,
		encoding: "utf-8",
		timeout: LIST_MS,
		windowsHide: true,
	});
	try {
		const rows: unknown = JSON.parse(stdout);
		return status === 0 && Array.isArray(rows) ? rows : null;
	} catch {
		return null;
	}
};

/** The ids of the sessions that Claude Code lists as running; null when it does not say. */
export const openSessions = (
	at: Pick<HostAt, "cwd" | "env">,
): ReadonlySet<string> | null => {
	const rows = sessionsAt(at);
	return rows && new Set(rows.map((row) => String(Object(row).sessionId)));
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
	start(turn: Turn, as: Start): void {
		const { cwd, env, dir } = this.#at;
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		const base = this.base(turn);
		const told = `${base}.txt`;
		const args = argsOf(turn, as, told);
		if (args.includes(told)) writeFileSync(told, tellAll(as), { mode: 0o600 });
		const call = { args, prompt: promptOf(turn, as), cwd };
		writeFileSync(`${base}.json`, JSON.stringify(call), { mode: 0o600 });
		const { status, error } = spawnSync(
			process.execPath,
			[LAUNCHER, "start", base],
			{
				cwd,
				env: {
					...{ ...env, ...as.load, ODIN_RUN: "1" },
					ODIN_RUN_NIGHT: as.isNight === true ? "1" : "",
				},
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
		mkdirSync(this.#at.dir, { recursive: true, mode: 0o700 });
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
		for (const end of ["json", "jsonl", "err", "txt"])
			rmSync(`${this.base(turn)}.${end}`, {
				force: true,
				recursive: true,
				maxRetries: 10,
			});
	}

	/** The sessions Claude Code lists as running; null when it does not say. */
	sessions(): readonly unknown[] | null {
		return sessionsAt(this.#at);
	}

	/** Whether a session whose turn started at `since` still runs; null when that cannot
	    be told. */
	isAtWork({ id }: Turn, since: number): boolean | null {
		const rows = this.sessions();
		// The boot time is only a guess: a clock that jumped moves it.
		if (rows === null) return isBeforeBoot(since) ? false : null;
		return rows.some((row) => Object(row).sessionId === id);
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

const isBeforeBoot = (at: number): boolean => at < Date.now() - uptime() * 1000;

/** True when the process `pid`, which ran at `since` (ms), still does. */
export const isRunning = (pid: number, since: number): boolean =>
	!isBeforeBoot(since) && isPidAlive(pid);
