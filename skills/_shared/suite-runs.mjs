// suite-runs.mjs: the full-suite run record, and the one judge of whether the project's full
// test suite passed on a commit. `odin queue` (src/suite-log.ts) appends one JSON line per
// run it finishes to `<git-common-dir>/odin/suite/runs.jsonl`, beside the proof record and
// outside every work tree; `odin suite-proof` reads it. A line the agent writes in a report
// (`- Full suite: ...`) proves nothing on its own.
//
// A line is schema 1: `{ schema, command, cwd, worktree, commit, commit_at_end, dirty,
// suite, started, ended, exit }`. `cwd` and `worktree` are real paths with `/`; `commit` and
// `commit_at_end` are HEAD at the start and at the end (null with no commit yet); `dirty` is
// true when the work tree had uncommitted changes at either time, an untracked file git does
// not ignore included (a file the commit lacks), or git could not tell.
//
// A commit is proven only by a run of exactly the configured `suite.command`
// (odin-config.mjs), from its work tree's top folder, that started and ended on that commit
// with a clean tree. Of those runs the last one in the file decides: a failed run after a
// pass makes the suite owed again. With no suite configured nothing is a suite run: the
// state is `unconfigured`. Every proven and owed reason names the command word for word:
// in solo mode `.odin/config.json` is not committed, so only that shows what ran.
//
// A line that cannot be read (torn, of a newer schema, a field of the wrong type) is broken,
// named by its line, never skipped: it may be the run that decides (standing rule
// degrade-distinguishes-broken). A person removes or repairs it.
//
// Importable: SUITE_RUNS_SCHEMA, suiteRunsFile, gitStateAt, isSuiteCommand, readSuiteRuns,
// judgeSuite, suiteNext, suiteProofAt.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadOdinConfig } from "./odin-config.mjs";
import { realPosix } from "./real-path.mjs";
import { commandProblem } from "./shell-need.mjs";
import { shellLine } from "./shell-word.mjs";

export const SUITE_RUNS_SCHEMA = 1;

/** The record of the repository whose git common dir is `commonDir`. */
export const suiteRunsFile = (commonDir) =>
	join(commonDir, "odin", "suite", "runs.jsonl");

/** `git ...args` in `cwd`: its trimmed output, or null when it failed. */
const gitOut = (cwd, args) => {
	const res = spawnSync(
		"git",
		["--no-optional-locks", "-c", "core.quotepath=off", ...args],
		{ cwd, encoding: "utf-8" },
	);
	return res.status === 0 ? res.stdout.trim() : null;
};

const commitOf = (cwd, rev) =>
	gitOut(cwd, ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`]) || null;

/** The work tree's top folder, its git common dir, HEAD (null with no commit yet) and
    whether it has uncommitted changes, an untracked file git does not ignore included
    (true when git cannot tell), and the files `changed`; null when `cwd` is in no work
    tree. */
export const gitStateAt = (cwd) => {
	const out = gitOut(cwd, [
		"rev-parse",
		"--path-format=absolute",
		"--show-toplevel",
		"--git-common-dir",
	]);
	const [top, commonDir] = (out ?? "").split(/\r?\n/);
	if (!top || !commonDir) return null;
	const status = gitOut(cwd, [
		"status",
		"--porcelain",
		"--untracked-files=normal",
	]);
	return {
		worktree: realPosix(top),
		commonDir,
		commit: commitOf(cwd, "HEAD"),
		dirty: status !== "",
		// Each line is `<two letters> <path>`; the first one lost its leading space.
		changed: (status ?? "")
			.split(/\r?\n/)
			.map((line) => line.trim().replace(/^\S+\s+/, ""))
			.filter(Boolean),
	};
};

const sameWords = (a, b) =>
	a.length === b.length && a.every((word, i) => word === b[i]);

/** True when `command` is the configured suite `suite` (null: none configured). */
export const isSuiteCommand = (command, suite) =>
	suite !== null && sameWords(command, suite);

const isText = (value) => typeof value === "string";
const isCommit = (value) => value === null || isText(value);

// Each field of a schema 1 line and its test.
const FIELDS = {
	schema: (value) => value === SUITE_RUNS_SCHEMA,
	command: (value) =>
		Array.isArray(value) && value.length > 0 && value.every(isText),
	cwd: isText,
	worktree: isText,
	commit: isCommit,
	commit_at_end: isCommit,
	dirty: (value) => typeof value === "boolean",
	suite: (value) => typeof value === "boolean",
	started: isText,
	ended: isText,
	exit: Number.isInteger,
};

const isRecord = (value) =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** The run on one line, or why it cannot be read. */
const runOfLine = (text) => {
	let line;
	try {
		line = JSON.parse(text);
	} catch {
		return { why: "not JSON (torn by a writer that crashed?)" };
	}
	if (!isRecord(line)) return { why: "not a JSON object" };
	const bad = Object.keys(FIELDS).find((key) => !FIELDS[key](line[key]));
	if (bad === "schema")
		return {
			why: `schema ${JSON.stringify(line.schema)}, not 1 (a newer odin?)`,
		};
	return bad === undefined ? { run: line } : { why: `bad field ${bad}` };
};

/** The text of `file`, "" when there is none yet. */
const textOf = (file) => {
	try {
		return readFileSync(file, "utf-8");
	} catch (error) {
		if (error?.code === "ENOENT") return "";
		throw error;
	}
};

/** The runs of the record `file` in the order they were written, and each line that
    cannot be read (`<file> line <n>: <why>`). Blank lines are skipped. A file that
    cannot be read throws. */
export const readSuiteRuns = (file) => {
	const runs = [];
	const broken = [];
	textOf(file)
		.split(/\r?\n/)
		.forEach((text, i) => {
			if (text.trim() === "") return;
			const read = runOfLine(text);
			if (read.run) runs.push(read.run);
			else broken.push(`${file} line ${i + 1}: ${read.why}`);
		});
	return { runs, broken };
};

const isSuiteRun = (run, command) =>
	run.suite && run.cwd === run.worktree && isSuiteCommand(run.command, command);

const isCleanOn = (run, commit) =>
	run.commit === commit && run.commit_at_end === commit && !run.dirty;

const NOT_CONFIGURED =
	"no full suite is configured: set suite.command in .odin/config.json";

/** Why the runs of `command` on `commit` do not count, "" with none: those with uncommitted
    changes, and those made below the top folder. */
const leftOutWhy = ({ runs, commit, command }) => {
	const on = runs.filter((run) => run.commit === commit);
	const dirty = on.filter((run) => isSuiteRun(run, command)).length;
	const below = on.filter(
		(run) => run.cwd !== run.worktree && isSuiteCommand(run.command, command),
	);
	const [first] = below;
	return [
		dirty > 0
			? `; ${dirty} run(s) on it had uncommitted changes or a head that moved, so they prove no commit`
			: "",
		first === undefined
			? ""
			: `; ${below.length} run(s) on it started in ${first.cwd}, not in the top folder ${first.worktree}, so they do not count`,
	].join("");
};

const SHOWN_FILES = 5;

/** The files that are not committed now, "" with none. */
const uncommitted = (files) => {
	if (files.length === 0) return "";
	const more = files.length - SHOWN_FILES;
	const rest = more > 0 ? ` and ${more} more` : "";
	return `; not committed now: ${files.slice(0, SHOWN_FILES).join(", ")}${rest}`;
};

/** How the last clean suite run on `commit` ended, `named` the suite in backticks. */
const runWhy = (run, commit, named) =>
	run.exit === 0
		? {
				state: "proven",
				why: `the full suite ${named} passed on ${commit} (ended ${run.ended})`,
				run,
			}
		: {
				state: "owed",
				why: `the latest full-suite run ${named} on ${commit} failed with exit ${run.exit} (ended ${run.ended})`,
				run,
			};

/** Whether the configured suite `command` passed on `commit`, from `runs` in file order:
    the last suite run on that commit from a clean tree decides (see the header). `left_out`
    is the end of `why` that says which runs do not count: one more of them changes it. */
export const judgeSuite = ({ runs, commit, command }) => {
	const none = { run: null, left_out: "" };
	if (command === null)
		return { ...none, state: "unconfigured", why: NOT_CONFIGURED };
	const named = `\`${shellLine(command)}\``;
	const run = runs.findLast(
		(r) => isSuiteRun(r, command) && isCleanOn(r, commit),
	);
	if (run !== undefined) return { ...none, ...runWhy(run, commit, named) };
	const left_out = leftOutWhy({ runs, commit, command });
	return {
		...none,
		state: "owed",
		why: `no run of the full suite ${named} on ${commit} from a clean work tree is recorded${left_out}`,
		left_out,
	};
};

/** The same, with the files that stand uncommitted now when a run was left out. */
const withFiles = (judged, changed) => {
	if (judged.left_out === "") return judged;
	const files = uncommitted(changed);
	return {
		...judged,
		why: `${judged.why}${files}`,
		left_out: `${judged.left_out}${files}`,
	};
};

/** What to run when the suite is not proven: the suite through `odin queue`, or how to
    configure one. */
export const suiteNext = (command) =>
	command === null
		? 'odin init --suite "<command>"'
		: `odin queue -- ${shellLine(command)}`;

const messageOf = (error) =>
	error instanceof Error ? error.message : String(error);

const broken = (why) => ({ state: "broken", why, problems: [why] });

/** The configured suite command of the work tree at `worktree`; throws when the config
    cannot be read, or when the command needs a shell: a recorded pass of it ran only its
    first part (shell-need.mjs). */
const suiteCommandAt = (worktree) => {
	const { command } = loadOdinConfig(worktree).suite;
	const problem = commandProblem("suite.command", command);
	if (problem !== null) throw new Error(problem);
	return command;
};

/** Whether the full suite passed on `commit` (default HEAD) of the repository at `cwd`:
    proven, owed (with the command to run), unconfigured (with how to configure one), or
    broken (with why). Never throws. */
export const suiteProofAt = (cwd, { commit: rev = "HEAD" } = {}) => {
	try {
		const state = gitStateAt(cwd);
		if (state === null) return broken(`not in a git work tree: ${cwd}`);
		const commit = commitOf(cwd, rev);
		if (commit === null) return broken(`no such commit: ${rev}`);
		const command = suiteCommandAt(state.worktree);
		const file = suiteRunsFile(state.commonDir);
		const read = readSuiteRuns(file);
		if (read.broken.length > 0)
			return {
				state: "broken",
				why: `the full-suite record has lines that cannot be read: ${read.broken[0]}`,
				problems: read.broken,
			};
		const judged = withFiles(
			judgeSuite({ runs: read.runs, commit, command }),
			state.changed,
		);
		const next = judged.state === "proven" ? null : suiteNext(command);
		const line = command === null ? null : shellLine(command);
		return { ...judged, commit, command, command_line: line, next, file };
	} catch (error) {
		return broken(messageOf(error));
	}
};
