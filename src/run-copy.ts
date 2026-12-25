// run-copy.ts: `odin run --log <file>` (run.ts): what the run shows on stderr and stdout
// is added to a file too, in the same order, line by line, as UTF-8 without a mark. So a
// window stays readable without a pipe, and another process can follow the run.
//   ODIN-RUN-START <time>   the first line;
//   ODIN-RUN-EXIT <code>    the last one. No line of the run's own begins like these two.
// The run works from top to bottom without an event loop, so it never sees the Ctrl+C that
// ends it. A small process beside it (run-cut.ts) waits for its end on a pipe, and writes
// what the run could not: the last lines of one that was cut off, with the code CUT_OFF.
//
// The file must be new, so nobody's file is touched and no end line of an earlier run is in
// it. Both processes write through the one handle that made it, never by its path, which
// may name the log of another run by then.
// A file in the repository's working tree that git does not ignore is refused: it would
// count as uncommitted work of nobody (run-uncommitted.ts), or a session could commit it.
//
// Importable: copyGiven, RunCopy, Writer, Where, Told, END, CUT_OFF.

import { spawn } from "node:child_process";
import { fstatSync, lstatSync, openSync, writeSync } from "node:fs";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { realPath, realPosix } from "../skills/_shared/real-path.mjs";
import { UsageError } from "./contract.ts";
import { type Repo, readGit } from "./status-git.ts";

export const END = "ODIN-RUN-EXIT";
/** The code of a run that was cut off, as a shell gives it after Ctrl+C. */
export const CUT_OFF = 130;

const CUT = fileURLToPath(new URL("./run-cut.ts", import.meta.url));

/** The worktree of a run, and the words that go on with it. */
export type Where = {
	readonly repo: Pick<Repo, "commonDir" | "root" | "gitDir">;
	readonly goOn: string;
};

/** A line on the pipe to run-cut.ts: where the run works; and at its end, when it could not
    write all, its exit code, and then what is missing (base64). */
export type Told =
	| Where
	| { readonly exitCode: number }
	| { readonly owed: string };

/** How long a run that is over waits until what it owes is through the pipe. */
const HAND_OVER_MS = 5_000;

/** Who calls: the folder it calls from, and what prints a line in its window alone. */
type Caller = {
	readonly cwd: string;
	readonly tell: (line: string) => void;
};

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

/** Throws when git would see `file` in a worktree of the caller's repository. */
const refuseInTree = (file: string, { cwd }: Caller): void => {
	const folder = dirname(file);
	const place = placeIn(folder);
	if (!place?.isInside || place.common !== placeIn(cwd)?.common) return;
	const name = `./${basename(file)}`;
	if (readGit(folder, ["check-ignore", "-q", "--", name]).ok) return;
	throw new Error(
		`--log ${file} is in the working tree of the repository, and git does not ignore it, so it would count as uncommitted work; give a path outside the repository or in an ignored folder. Nothing was started`,
	);
};

const codeOf = (error: unknown) => (error as NodeJS.ErrnoException).code;

/** The handle of `file`, made new, to add to and to read; throws when it is there. */
const madeNew = (file: string): number => {
	const taken = () =>
		new Error(
			`--log ${file} is there already; name a file that does not exist yet. Nothing was started`,
		);
	// Windows would follow a link that leads nowhere.
	if (lstatSync(file, { throwIfNoEntry: false }) !== undefined) throw taken();
	try {
		const handle = openSync(file, "ax+");
		// Such as NUL, which Windows finds in every folder.
		if (fstatSync(handle).isFile()) return handle;
	} catch (error) {
		if (codeOf(error) !== "EEXIST")
			throw new Error(
				`--log ${file} cannot be opened (${codeOf(error)}); nothing was started`,
			);
	}
	throw taken();
};

/** Starts the process that waits for the end of this one, with the log `handle` of `file`
    (run-cut.ts); the pipe to it, or null when it did not start. That is no stdin here:
    Node destroys the stdin of a child, with all that still waits in it, once the child
    exits, and this one does so at once (`start`). */
const watched = (file: string, handle: number) => {
	const child = spawn(process.execPath, [CUT, "start", file], {
		// Not the caller's folder, which could not be deleted meanwhile on Windows.
		cwd: tmpdir(),
		detached: true,
		stdio: ["ignore", "ignore", "ignore", "pipe", handle],
		windowsHide: true,
	});
	child.on("error", () => {});
	child.unref();
	const pipe = child.stdio[3] as Socket | null | undefined;
	if (child.pid === undefined || !pipe) return null;
	pipe.on("error", () => {});
	return pipe.unref();
};

/** Writes through a handle, and keeps what could not be written yet. */
export class Writer {
	readonly #handle: number;
	owed: Buffer;

	constructor(handle: number, owed: Buffer = Buffer.alloc(0)) {
		this.#handle = handle;
		this.owed = owed;
	}

	/** Writes `more` after what is owed; throws when some of it is still owed. */
	write(more = ""): void {
		this.owed = Buffer.concat([this.owed, Buffer.from(more)]);
		while (this.owed.length > 0)
			this.owed = this.owed.subarray(writeSync(this.#handle, this.owed));
	}
}

/** The last thing a run prints, and its exit code. */
type Last = { readonly text: string; readonly exitCode: number };

/** The log of a run. */
export class RunCopy {
	readonly #file: string;
	readonly #tell: Caller["tell"];
	readonly #writer: Writer;
	readonly #watcher: ReturnType<typeof watched>;
	#hasTold = false;

	constructor(file: string, { tell }: Caller) {
		const handle = madeNew(file);
		this.#file = file;
		this.#tell = tell;
		this.#writer = new Writer(handle);
		this.#watcher = watched(file, handle);
		if (this.#watcher === null)
			tell(`the log ${file} will not say so when this run is cut off`);
		this.#write(`ODIN-RUN-START ${new Date().toISOString()}\n`);
	}

	#write(text: string): void {
		try {
			this.#writer.write(text);
		} catch (error) {
			if (this.#hasTold) return;
			this.#hasTold = true;
			this.#tell(
				`the log ${this.#file} cannot be written (${codeOf(error)}); the run goes on, and tries again with its next line`,
			);
		}
	}

	#toWatcher(told: Told): void {
		this.#watcher?.write(`${JSON.stringify(told)}\n`);
	}

	/** Adds `text`, whole lines that the run shows. */
	readonly add = (text: string): void =>
		this.#write(text.replace(/^(?=ODIN-RUN-(?:START|EXIT) )/gm, " "));

	/** Says where the run works, for the last lines if it is cut off. To be called once:
	    until the run is over, only the first write to the pipe goes out. */
	readonly worksIn = (where: Where): void => this.#toWatcher(where);

	/** Adds the last thing the run prints, and its end; what cannot be written now, the
	    process beside it writes later. */
	readonly end = (last: Last): void => {
		this.add(last.text);
		this.#write(`${END} ${last.exitCode}\n`);
		if (this.#writer.owed.length > 0) this.#handOver(last);
	};

	/** Gives the process beside this one what is owed, the code first, so that a long text
	    that does not get through is never taken for a run that was cut off. The text waits
	    until the code is out: Node joins lines that wait into one write, and gives them up
	    together. This process stays until all is through, or HAND_OVER_MS. */
	#handOver({ exitCode }: Last): void {
		const pipe = this.#watcher;
		if (pipe === null) return;
		const giveUp = setTimeout(() => pipe.destroy(), HAND_OVER_MS);
		pipe.once("close", () => clearTimeout(giveUp));
		pipe.ref().write(`${JSON.stringify({ exitCode })}\n`, (error) => {
			if (error) return;
			this.#toWatcher({ owed: this.#writer.owed.toString("base64") });
			pipe.end(() => pipe.destroy());
		});
	}
}

/** The log that the call `args` asks for, started; undefined without `--log`. Throws,
    with nothing changed, when it cannot be had. */
export const copyGiven = (
	args: readonly string[],
	caller: Caller,
): RunCopy | undefined => {
	const path = pathGiven(args);
	if (path === undefined) return undefined;
	const full = resolve(caller.cwd, path);
	// The folder by its real path: a link may lead into the working tree.
	const file = join(realPath(dirname(full)), basename(full));
	refuseInTree(file, caller);
	return new RunCopy(file, caller);
};
