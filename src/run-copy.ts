// run-copy.ts: `odin run --log <file>` (run.ts): what the run shows on stderr and stdout
// is added to a file too, in the same order, line by line, as UTF-8 without a mark. So a
// window stays readable without a pipe, and another process can follow the run.
//   ODIN-RUN-START <time> <id>   the first line;
//   ODIN-RUN-EXIT <code>         the last one, however the run ended. No line of the run's
//                                own begins like these two.
// The run works from top to bottom without an event loop, so it never sees the Ctrl+C that
// ends it. A small process beside it (run-cut.ts) waits for its end on a pipe, and writes
// the last lines, with the code CUT_OFF, when the run did not.
//
// The file starts anew with every run, so that no end line of an earlier run is left in it.
// Only an empty file or the log of a run that ended is replaced: any other file may be
// somebody's work, and a log without an end may belong to a run that still writes it.
// A file in the repository's working tree that git does not ignore is refused: it would
// count as uncommitted work of nobody (run-uncommitted.ts), or a session could commit it.
//
// Importable: copyGiven, RunCopy, Where, isLogOf, hasEnd, END, CUT_OFF.

import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { realPosix } from "../skills/_shared/real-path.mjs";
import { UsageError } from "./contract.ts";
import { type Repo, readGit } from "./status-git.ts";

const START = "ODIN-RUN-START";
export const END = "ODIN-RUN-EXIT";
/** The code of a run that was cut off, as a shell gives it after Ctrl+C. */
export const CUT_OFF = 130;

const CUT = fileURLToPath(new URL("./run-cut.ts", import.meta.url));

/** The worktree of a run, and the words that go on with it. */
export type Where = {
	readonly repo: Pick<Repo, "commonDir" | "root" | "gitDir">;
	readonly goOn: string;
};

/** The log of a run: its path, and the id of the run in its first line. */
type Log = { readonly file: string; readonly id: string };

/** Who calls: the folder it calls from, and what prints a line in its window alone. */
type Caller = {
	readonly cwd: string;
	readonly tell: (line: string) => void;
};

/** Whether `text` is what the log of the run `id` holds. */
export const isLogOf = (text: string, { id }: Pick<Log, "id">): boolean => {
	const [first = ""] = text.split("\n", 1);
	return first.startsWith(`${START} `) && first.endsWith(` ${id}`);
};

/** Whether the log `text` says how its run ended. */
export const hasEnd = (text: string): boolean =>
	new RegExp(`\\n${END} \\d+\\n$`).test(text);

/** The path that `args` gives, looked up before the rest of the call is checked, so that
    the log also says what is wrong with it; undefined without `--log`. */
const pathGiven = (args: readonly string[]): string | undefined => {
	const { log } = parseArgs({
		args: [...args],
		options: { log: { type: "string" } },
		strict: false,
	}).values;
	if (log === undefined) return undefined;
	if (typeof log === "string" && /^[^-]/.test(log.trim())) return log;
	throw new UsageError("--log takes the path of a file");
};

const cannotOpen = ({ file }: Log, error: unknown): Error =>
	new Error(
		`--log ${file} cannot be opened (${(error as NodeJS.ErrnoException).code}); nothing was started`,
	);

/** The repository of `folder` and whether that is in its working tree; null when git
    knows none. */
const placeIn = (folder: string) => {
	const run = readGit(folder, [
		"rev-parse",
		"--path-format=absolute",
		"--git-common-dir",
		"--is-inside-work-tree",
	]);
	if (!run.ok) return null;
	const [common = "", isInside = ""] = run.stdout.trim().split(/\r?\n/);
	return { common: realPosix(common), isInside: isInside === "true" };
};

/** Throws when git would see the log in a worktree of the caller's repository. */
const refuseInTree = ({ file }: Log, { cwd }: Caller): void => {
	const folder = dirname(file);
	const place = placeIn(folder);
	if (!place?.isInside || place.common !== placeIn(cwd)?.common) return;
	const name = `./${basename(file)}`;
	if (readGit(folder, ["check-ignore", "-q", "--", name]).ok) return;
	throw new Error(
		`--log ${file} is in the working tree of the repository, and git does not ignore it, so it would count as uncommitted work; give a path outside the repository or in an ignored folder. Nothing was started`,
	);
};

/** What the file of `log` holds; null when it is not there. */
const heldBy = (log: Log): string | null => {
	try {
		return readFileSync(log.file, "utf-8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		throw cannotOpen(log, error);
	}
};

/** Throws when `held`, what the file holds, must not be replaced (see the header). */
const refuseHeld = ({ file }: Log, held: string): void => {
	if (held === "") return;
	if (!held.startsWith(`${START} `))
		throw new Error(
			`--log ${file} is there already and is not a log of odin run; give another path. Nothing was started`,
		);
	if (!hasEnd(held))
		throw new Error(
			`--log ${file} has no end line: another run still writes it, or was killed; give another path. Nothing was started`,
		);
};

/** Writes the first line of `log`. */
const begin = (log: Log): void => {
	const held = heldBy(log);
	if (held !== null) refuseHeld(log, held);
	const first = `${START} ${new Date().toISOString()} ${log.id}\n`;
	try {
		// Of two runs that make the same new file at once, one is refused.
		writeFileSync(log.file, first, { flag: held === null ? "wx" : "w" });
	} catch (error) {
		throw cannotOpen(log, error);
	}
};

/** Starts the process that waits for the end of this one (run-cut.ts); what it gets on
    its stdin, or null when it did not start. */
const watched = ({ file, id }: Log) => {
	const child = spawn(process.execPath, [CUT, "start", file, id], {
		// Not the caller's folder, which could not be deleted meanwhile on Windows.
		cwd: tmpdir(),
		detached: true,
		stdio: ["pipe", "ignore", "ignore"],
		windowsHide: true,
	});
	child.on("error", () => {});
	child.stdin.on("error", () => {});
	child.unref();
	(child.stdin as typeof child.stdin & { unref: () => void }).unref();
	return child.pid === undefined ? null : child.stdin;
};

/** The log of a run. */
export class RunCopy {
	readonly #file: string;
	readonly #tell: Caller["tell"];
	readonly #watcher: ReturnType<typeof watched>;
	/** What could not be written yet. */
	#owed = "";
	#hasTold = false;

	constructor(log: Log, { tell }: Caller) {
		this.#file = log.file;
		this.#tell = tell;
		begin(log);
		this.#watcher = watched(log);
		if (this.#watcher === null)
			tell(`the log ${log.file} will not say so when this run is cut off`);
	}

	#write(text: string): void {
		this.#owed += text;
		try {
			appendFileSync(this.#file, this.#owed);
			this.#owed = "";
		} catch (error) {
			if (this.#hasTold) return;
			this.#hasTold = true;
			this.#tell(
				`the log ${this.#file} cannot be written (${(error as NodeJS.ErrnoException).code}); the run goes on without it`,
			);
		}
	}

	/** Adds `text`, whole lines that the run shows. */
	readonly add = (text: string): void =>
		this.#write(text.replace(/^(?=ODIN-RUN-(?:START|EXIT) )/gm, " "));

	/** Says which worktree the run works in, for the last lines if it is cut off. To be
	    called once: without an event loop, only the first write to the pipe goes out. */
	readonly worksIn = (where: Where): void => {
		this.#watcher?.write(JSON.stringify(where));
	};

	/** Adds the last thing the run prints, and its end. */
	readonly end = ({
		text,
		exitCode,
	}: {
		readonly text: string;
		readonly exitCode: number;
	}): void => {
		this.add(text);
		this.#write(`${END} ${exitCode}\n`);
	};
}

/** The log that the call `args` asks for, started; undefined without `--log`. Throws,
    with nothing changed, when it cannot be had. */
export const copyGiven = (
	args: readonly string[],
	caller: Caller,
): RunCopy | undefined => {
	const path = pathGiven(args);
	if (path === undefined) return undefined;
	const log = { file: resolve(caller.cwd, path), id: randomUUID() };
	refuseInTree(log, caller);
	return new RunCopy(log, caller);
};
