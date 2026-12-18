// run-host.ts: the one file of `odin run` that calls the `claude` program. Background
// sessions are a preview feature of Claude Code, so what it may change is read here and
// nowhere else, strictly, as https://code.claude.com/docs/en/agent-view describes it:
//   claude --bg --name <name> <prompt>   starts a session, which prints its short id
//   claude agents --json --all           lists the sessions, finished ones too
// No permission flag is passed: a session starts in the developer's own default mode.
// A session's `state` and `status` must be values of the lists below; any other, or an
// answer that is no list, is a Stopped (run-step.ts), never "finished". Fields it does
// not use are ignored. Other people's sessions in the list are never judged.
//
// Importable: Host, NotStarted, Session.

import { closeSync, openSync, readFileSync } from "node:fs";
import { stripVTControlCharacters } from "node:util";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { spawnToolSync } from "../skills/_shared/spawn-tool.mjs";
import { Stopped } from "./run-step.ts";

/** `claude` refused to start the session: none is at work. */
export class NotStarted extends Stopped {
	override name = "NotStarted";
}

const SESSION_STATES = [
	"working",
	"blocked",
	"done",
	"failed",
	"stopped",
] as const;
const PROCESS_STATUSES = ["busy", "waiting", "idle"] as const;

type Row = { readonly [field: string]: unknown };

/** One background session, as the list gives it. */
export type Session = {
	readonly id: string;
	/** Its full id, which its ask markers name; null when the list gives none. */
	readonly sessionId: string | null;
	readonly state: (typeof SESSION_STATES)[number];
	/** Null when its process has ended. */
	readonly status: (typeof PROCESS_STATUSES)[number] | null;
	/** What it waits for, in Claude Code's words, or null. */
	readonly waitingFor: string | null;
	readonly startedAt: number;
};

const LIST_TIMEOUT_MS = 60_000;

/** `text` on one line, without control characters: it is printed on a terminal. */
const plain = (text: string): string =>
	stripVTControlCharacters(text).replace(/\s+/g, " ").trim();

const textOf = (value: unknown): string | null =>
	typeof value === "string" && value !== "" ? plain(value) : null;

/** `value` when it is one of `known`, else a Stopped that shows it. */
const knownOf = <T extends string>(
	value: unknown,
	{ known, what }: { readonly known: readonly T[]; readonly what: string },
): T => {
	const found = known.find((k) => k === value);
	if (found !== undefined) return found;
	throw new Stopped(
		`session ${what} ${JSON.stringify(value)}: odin run cannot tell what it does; look with claude agents`,
	);
};

const sessionOf = (row: Row): Session => {
	const id = String(row.id);
	return {
		id,
		sessionId: textOf(row.sessionId),
		state: knownOf(row.state, {
			known: SESSION_STATES,
			what: `${id} has the unknown state`,
		}),
		status:
			row.status === undefined
				? null
				: knownOf(row.status, {
						known: PROCESS_STATUSES,
						what: `${id} has the unknown status`,
					}),
		waitingFor: textOf(row.waitingFor),
		startedAt: typeof row.startedAt === "number" ? row.startedAt : Number.NaN,
	};
};

const isRow = (value: unknown): value is Row =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** Why a call of `claude` in `cwd` gave nothing, with the fix when it is known. */
const failure = ({
	what,
	cwd,
	run,
	said,
}: {
	readonly what: string;
	readonly cwd: string;
	readonly run: ReturnType<typeof spawnToolSync>;
	readonly said: string;
}): string => {
	const code = (run.error as NodeJS.ErrnoException | undefined)?.code;
	if (code === "ENOENT")
		return "there is no claude command on PATH: install Claude Code, or add it to PATH, then run odin run again";
	if (/workspace not trusted/i.test(said))
		return `Claude Code does not trust this folder yet: run claude in ${cwd} once, accept, then run odin run again`;
	const why = plain(said) || run.error?.message || `exit ${run.status}`;
	return `${what}: ${why}`;
};

const STARTED = /^backgrounded\W+([\w-]+)/m;

export class Host {
	readonly #cwd: string;
	readonly #env: NodeJS.ProcessEnv;

	constructor({
		cwd,
		env,
	}: {
		readonly cwd: string;
		readonly env: NodeJS.ProcessEnv;
	}) {
		this.#cwd = cwd;
		this.#env = env;
	}

	/** Starts a session with `prompt` in the worktree: its short id. What `claude` prints
	    goes to the file `log`: a pipe would stay open as long as the background service
	    it may start, and with it this call. */
	start({
		name,
		prompt,
		log,
	}: {
		readonly name: string;
		readonly prompt: string;
		readonly log: string;
	}): string {
		const out = openSync(log, "w");
		let run: ReturnType<typeof spawnToolSync>;
		try {
			run = spawnToolSync("claude", ["--bg", "--name", name, prompt], {
				cwd: this.#cwd,
				env: this.#env,
				encoding: "utf-8",
				stdio: ["ignore", out, out],
				windowsHide: true,
			});
		} finally {
			closeSync(out);
		}
		const said = stripVTControlCharacters(readFileSync(log, "utf-8"));
		if (run.status !== 0)
			throw new NotStarted(
				failure({
					what: "claude could not start a session",
					cwd: this.#cwd,
					run,
					said,
				}),
			);
		const id = STARTED.exec(said)?.[1];
		if (id !== undefined) return id;
		throw new Stopped(
			`claude --bg named no session: ${plain(said) || "it printed nothing"}; look with claude agents. Run odin run again to look for it by its name`,
		);
	}

	#rows(): readonly Row[] {
		const run = spawnToolSync("claude", ["agents", "--json", "--all"], {
			cwd: this.#cwd,
			env: this.#env,
			encoding: "utf-8",
			timeout: LIST_TIMEOUT_MS,
			windowsHide: true,
		});
		if (run.status !== 0)
			throw new Stopped(
				failure({
					what: "claude could not list its sessions",
					cwd: this.#cwd,
					run,
					said: run.stderr ?? "",
				}),
			);
		let listed: unknown;
		try {
			listed = JSON.parse(run.stdout);
		} catch {
			throw new Stopped("claude agents --json printed no JSON");
		}
		if (!Array.isArray(listed) || !listed.every(isRow))
			throw new Stopped("claude agents --json printed no list of sessions");
		return listed.filter((row) => row.kind === "background");
	}

	/** The session `id`, or null when it is not listed. */
	read(id: string): Session | null {
		const [row, ...more] = this.#rows().filter((r) => r.id === id);
		if (more.length > 0)
			throw new Stopped(`claude agents --json lists session ${id} twice`);
		return row === undefined ? null : sessionOf(row);
	}

	/** The id of the session called `name` that started here at `since` (ms) or later, or
	    null for none. */
	named({
		name,
		since,
	}: {
		readonly name: string;
		readonly since: number;
	}): string | null {
		const here = realPosix(this.#cwd);
		const ids = this.#rows()
			.filter(
				(r) =>
					r.name === name &&
					typeof r.cwd === "string" &&
					realPosix(r.cwd) === here &&
					Number(r.startedAt) >= since,
			)
			.map((r) => String(r.id));
		if (ids.length > 1)
			throw new Stopped(
				`cannot tell which session is the step's: ${ids.join(", ")} are all called ${name}; look with claude agents`,
			);
		return ids[0] ?? null;
	}
}
