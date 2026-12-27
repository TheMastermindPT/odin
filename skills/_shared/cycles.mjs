// cycles.mjs — the cycle metrics log (S15-cycle-metrics, D24): where it lives and how
// one branch's cycle reads. The log is one shard per worktree,
// `<git-common-dir>/odin/cycles/<wt-id>.jsonl` (W3c: cycleShardId names it), plus the
// legacy single file `<git-common-dir>/odin/cycles.jsonl` older hooks wrote; both are
// shared by every worktree of a repository and never committed. The hook
// hooks/record-cycle-event.mjs appends to its worktree's shard; every reader reads all
// the files together through readAllCycleLogs, so a removed worktree's lines still count.
//
// CLI: `node cycles.mjs [--branch <name>]` prints one branch's cycle, with the
// stage, waiting and agent times and the brief sizes cycle-timing.mjs reads (default: the
// current branch; `(detached)` reads the lines written on a detached HEAD). No log, or
// no line for the branch, prints `records: none`; a git failure, a directory outside
// a repository, an unreadable log file or a bad option prints `cycles: broken: <detail>`
// on stderr, exit 2. `node cycles.mjs --archive --branch <name>` moves that branch's
// lines from every log file to `cycles-archive.jsonl` beside them and prints `archived:
// <n> line(s) of <name> to <archive>` (S26, D36).
//
// Importable: cycleLogPath, cycleShardId, cycleShardPath, cycleCommonAt, DETACHED,
// stageName, readCommonDir, readHeadBranch, readHeadFile, OUTSIDE_REPOSITORY,
// summarise, parseRecords, splitBranchLines, readAllCycleLogs, readWorktreeCycles,
// runCli.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	lstatSync,
	readdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import {
	agentLines,
	briefLines,
	stageLines,
	waitingLine,
} from "./cycle-timing.mjs";
import { isMain } from "./is-main.mjs";
import { realPosix } from "./real-path.mjs";

export const DETACHED = "(detached)";
const HEADS = "refs/heads/";

const STAGE_PREFIX = "odin:";

/** The legacy single log of the repository whose absolute git common dir is
    `commonDir`: still read, never written by the hook any more. */
export const cycleLogPath = (commonDir) =>
	resolve(commonDir, "odin", "cycles.jsonl");

/** The folder of the per-worktree shards. */
const cycleShardDir = (commonDir) => resolve(commonDir, "odin", "cycles");

/** The shard id of the worktree at `worktree`: its basename with anything but word
    characters, `.` and `-` made `_`, a `-`, and the first 8 hex of the sha256 of its
    real posix path. On win32 the path is lower-cased first, since `C:\Repo` and
    `c:\repo` are one folder there. */
export function cycleShardId(worktree) {
	const real = realPosix(worktree);
	const key = process.platform === "win32" ? real.toLowerCase() : real;
	const hex = createHash("sha256").update(key).digest("hex").slice(0, 8);
	const name = basename(key).replace(/[^\w.-]/g, "_") || "root";
	return `${name}-${hex}`;
}

/** The shard the hook appends to for the worktree at `worktree`. */
export const cycleShardPath = (commonDir, worktree) =>
	join(cycleShardDir(commonDir), `${cycleShardId(worktree)}.jsonl`);

// The common start of git's two answers for a directory in no repository at all
// (git run with LC_ALL=C): "(or any of the parent directories)" and, where
// discovery stops at a filesystem boundary, "(or any parent up to mount point …)"
// (S15 revision 3). A `.git` pointer to a missing folder ("not a git repository:
// <path>") does not match and stays broken.
export const OUTSIDE_REPOSITORY = "not a git repository (or any";

const firstLine = (text) => (text ?? "").split(/\r?\n/)[0] || "(no message)";

/** Reads a `git rev-parse --path-format=absolute --git-common-dir` result
    `{ status, out, err }` run in `dir`: `{ common }`, `{ outside: true }` when
    `dir` is in no repository, or `{ problem }` when git refused it. */
export function readCommonDir(res, dir) {
	if (res.status === 0) return { common: res.out };
	if ((res.err ?? "").includes(OUTSIDE_REPOSITORY)) return { outside: true };
	return { problem: `git refused ${dir}: ${firstLine(res.err)}` };
}

/** Reads a `git symbolic-ref --quiet HEAD` result: `{ branch }` (null when HEAD
    is detached or names no branch) or `{ problem }` when git could not read it. */
export function readHeadBranch(res) {
	if (res.status === 0)
		return {
			branch: res.out.startsWith(HEADS) ? res.out.slice(HEADS.length) : null,
		};
	if (res.status === 1) return { branch: null };
	return { problem: `git could not read HEAD: ${firstLine(res.err)}` };
}

const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
// A ref name git refuses (git check-ref-format): a part starting with `.` or ending
// with `.lock`, `..`, a control character, space, `~^:?*[\`, `@{`, `//`, a trailing
// `/` or `.`, or `@` alone.
const BAD_REF =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: git refuses control characters in a ref name.
	/(?:^|\/)\.|\.lock(?:\/|$)|\.\.|[\u0000-\u0020\u007f~^:?*[\\]|@\{|\/\/|[/.]$|^@$/;
// A reftable repository keeps this placeholder in its HEAD file.
const REFTABLE_HEAD = "refs/heads/.invalid";

/** True when `ref` (null: no `ref: ` line) is a ref name git accepts under refs/. */
const isGoodRef = (ref) =>
	typeof ref === "string" && ref.startsWith("refs/") && !BAD_REF.test(ref);

/** Reads the text of a worktree's `HEAD` file as `git symbolic-ref` would:
    `{ branch }` (null when HEAD is detached or names no branch), `{ reftable: true }`
    when the file is a reftable placeholder (ask git), or `{ problem }` when git could
    not read it either. */
export function readHeadFile(text) {
	const head = text.trim();
	if (OBJECT_ID.test(head)) return { branch: null };
	const ref = head.startsWith("ref: ") ? head.slice(5).trim() : null;
	if (ref === REFTABLE_HEAD) return { reftable: true };
	if (!isGoodRef(ref))
		return { problem: `git could not read HEAD: ${firstLine(head)}` };
	return { branch: ref.startsWith(HEADS) ? ref.slice(HEADS.length) : null };
}

/** The odin stage a command or skill name starts (`odin:implement` →
    `implement`), or null when it is not one. */
export function stageName(name) {
	if (typeof name !== "string" || !name.startsWith(STAGE_PREFIX)) return null;
	return name.slice(STAGE_PREFIX.length) || null;
}

/** Each log line parsed, or `null` for a line that is not a JSON object. */
function parseLines(text) {
	return text
		.split(/\r?\n/)
		.filter((line) => line.trim() !== "")
		.map((line) => {
			try {
				const rec = JSON.parse(line);
				return rec && typeof rec === "object" && !Array.isArray(rec)
					? rec
					: null;
			} catch {
				return null;
			}
		});
}

/** The log's records in log order, and how many non-blank lines are not a JSON
    object (`malformed`: counted, never dropped silently). */
export function parseRecords(text) {
	const parsed = parseLines(text);
	const records = parsed.filter((rec) => rec !== null);
	return { records, malformed: parsed.length - records.length };
}

/** The log's raw lines split by owner: `own` holds the lines that parse to a
    record of `branch`, `rest` every other line (another branch's, unreadable),
    each in log order. Blank lines are dropped. */
export function splitBranchLines(text, branch) {
	const own = [];
	const rest = [];
	for (const line of text.split(/\r?\n/).filter((l) => l.trim() !== "")) {
		const [rec] = parseLines(line);
		(rec !== null && rec.branch === branch ? own : rest).push(line);
	}
	return { own, rest };
}

/** What is at `path`: "absent", "folder", "file", or "dangling" (a link to nothing). */
function entryKind(path) {
	if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return "absent";
	const stat = statSync(path, { throwIfNoEntry: false });
	if (stat === undefined) return "dangling";
	return stat.isDirectory() ? "folder" : "file";
}

/** Throws unless the folder at `path` is a folder or absent. */
function expectFolder(path, what) {
	const kind = entryKind(path);
	if (kind === "dangling")
		throw brokenAt(path, `${what} is a link to a missing folder: ${path}`);
	if (kind === "file") throw brokenAt(path, `${what} is not a folder: ${path}`);
	return kind === "folder";
}

/** An Error with `message` whose `path` names the log file or folder that broke, so a
    reader reports that path (never the legacy log's in its place). */
function brokenAt(path, message) {
	return Object.assign(new Error(message), { path });
}

/** Every cycle log file of the repository: the legacy log when present, then each
    `cycles/*.jsonl` shard by name (a `.tmp` file being written is not one). A log
    folder or shard folder that is not a folder, or is a link to nothing, is broken,
    never an empty log (degrade-distinguishes-broken). */
function cycleLogFiles(commonDir) {
	const legacy = cycleLogPath(commonDir);
	if (!expectFolder(dirname(legacy), "log folder")) return [];
	const shards = cycleShardDir(commonDir);
	const files = entryKind(legacy) === "absent" ? [] : [legacy];
	if (!expectFolder(shards, "cycle shard folder")) return files;
	const names = readdirSync(shards)
		.filter((name) => name.endsWith(".jsonl"))
		.sort();
	return [...files, ...names.map((name) => join(shards, name))];
}

/** The text of the log file at `file`; throws a broken detail naming it. */
function readCycleFile(file) {
	try {
		return readFileSync(file, "utf-8");
	} catch (err) {
		throw brokenAt(file, `cannot read ${file} (${err?.code ?? err?.message})`);
	}
}

/** Each record of `text` with its sort time: its own, or for an undated one the
    time of the last dated record before it in the same file, so it stays beside it. */
function timedRecords(text) {
	let last = Number.NEGATIVE_INFINITY;
	return parseRecords(text).records.map((rec) => {
		const ms = Date.parse(rec?.time);
		if (!Number.isNaN(ms)) last = ms;
		return { rec, ms: last };
	});
}

/** The index of the stream whose next record is earliest (the first such stream on a
    tie), or -1 when every stream is used up. */
function earliestHead(streams, heads) {
	let best = -1;
	let bestMs = Number.POSITIVE_INFINITY;
	for (let i = 0; i < streams.length; i++) {
		const next = streams[i][heads[i]];
		// A sort time is finite or -Infinity, never +Infinity: the first open stream wins.
		if (next !== undefined && next.ms < bestMs) {
			best = i;
			bestMs = next.ms;
		}
	}
	return best;
}

/** The streams' records merged by time, stably: each stream keeps its own order (a
    clock that stepped back inside one file never reorders it), and on a tie the
    earlier stream goes first. */
function mergeByTime(streams) {
	const heads = streams.map(() => 0);
	const out = [];
	for (let i = earliestHead(streams, heads); i >= 0; ) {
		out.push(streams[i][heads[i]].rec);
		heads[i]++;
		i = earliestHead(streams, heads);
	}
	return out;
}

/** Every cycle log file of the repository read together: `{ exists, records,
    malformed, malformedByFile, files }`. `exists` is false only when there is no
    legacy log and no shard. The files' records merge by time, stably (the legacy log
    first, then the shards by name), each file keeping its own order; an undated
    record stays beside the record before it. `malformedByFile` names each file with
    unreadable lines. A file or folder that cannot be read throws. */
export function readAllCycleLogs(commonDir) {
	const files = cycleLogFiles(commonDir);
	const streams = [];
	const malformedByFile = {};
	for (const file of files) {
		const text = readCycleFile(file);
		const { malformed } = parseRecords(text);
		if (malformed > 0) malformedByFile[file] = malformed;
		streams.push(timedRecords(text));
	}
	const malformed = Object.values(malformedByFile).reduce((s, n) => s + n, 0);
	return {
		exists: files.length > 0,
		records: mergeByTime(streams),
		malformed,
		malformedByFile,
		files,
	};
}

/** One worktree's own cycle records, read on their own: the records of its shard
    (cycleShardPath) and the legacy log's records of `branch`, each file in its own
    order (shard first): `{ records, malformedByFile, files }`. A missing file is no
    record; a log folder, shard folder or file that cannot be read throws, as in
    readAllCycleLogs. */
export function readWorktreeCycles(commonDir, worktree, branch) {
	const legacy = cycleLogPath(commonDir);
	const shard = cycleShardPath(commonDir, worktree);
	if (!expectFolder(dirname(legacy), "log folder"))
		return { records: [], malformedByFile: {}, files: [] };
	expectFolder(dirname(shard), "cycle shard folder");
	const files = [shard, legacy].filter((file) => entryKind(file) !== "absent");
	const records = [];
	const malformedByFile = {};
	for (const file of files) {
		const parsed = parseRecords(readCycleFile(file));
		if (parsed.malformed > 0) malformedByFile[file] = parsed.malformed;
		records.push(
			...(file === legacy
				? parsed.records.filter((rec) => rec.branch === branch)
				: parsed.records),
		);
	}
	return { records, malformedByFile, files };
}

const count = (n) => (Number.isInteger(n) && n > 0 ? n : 0);

/** Agents started, each `agent_id` once; a line without one counts once. */
function dispatchCount(dispatches) {
	const ids = new Set();
	let anonymous = 0;
	for (const rec of dispatches) {
		if (typeof rec.agent_id === "string") ids.add(rec.agent_id);
		else anonymous++;
	}
	return ids.size + anonymous;
}

const unreadableLine = (n, where) =>
	`diagnostic: ${n} unreadable line${n === 1 ? "" : "s"} in ${where}`;

/** The output lines for `branch` (null: detached) from readAllCycleLogs' `read`, or
    `records: none` when the branch has no line. With `hidesPaths` no log is named, only
    how many there are: for text that leaves the computer. */
export function summarise(read, branch, hidesPaths = false) {
	const own = read.records.filter((rec) => rec.branch === branch);
	const lines = [`cycles: ${branch ?? DETACHED}`];
	if (own.length === 0) lines.push("records: none");
	else {
		const of = (event) => own.filter((rec) => rec.event === event);
		lines.push(
			...(hidesPaths
				? [`logs: ${read.files.length}`]
				: read.files.map((file) => `log: ${file}`)),
			...stageLines(own),
			`decisions: ${of("decision").reduce((sum, rec) => sum + count(rec.questions), 0)}`,
			`dispatches: ${dispatchCount(of("dispatch"))}`,
			waitingLine(own),
			...agentLines(own),
			...briefLines(own),
			`first: ${own[0].time}`,
			`last: ${own.at(-1).time}`,
		);
	}
	for (const [file, n] of Object.entries(read.malformedByFile))
		lines.push(unreadableLine(n, hidesPaths ? "a cycle log" : file));
	return lines;
}

/** git's `{ status, out, err }` in `cwd` (English messages), or a thrown broken
    detail when git could not run. */
function gitOut(cwd, args) {
	const res = spawnSync("git", args, {
		cwd,
		encoding: "utf-8",
		env: { ...process.env, LC_ALL: "C" },
		windowsHide: true,
	});
	if (res.error) throw new Error(`git could not run (${res.error.message})`);
	return {
		status: res.status,
		out: (res.stdout ?? "").trim(),
		err: (res.stderr ?? "").trim(),
	};
}

/** The answer's value, or its problem thrown as a broken detail. */
function orThrow(answer) {
	if (answer.problem) throw new Error(answer.problem);
	return answer;
}

/** True when `value` cannot be an option's value (absent, empty, an option). */
const missingValue = (value) =>
	value === undefined || value === "" || value.startsWith("--");

/** `{ branch, archive }` from `--branch <name>` and `--archive`; throws on a bad
    option. `--archive` never defaults to the current branch. */
function parseArgs(argv) {
	const opts = {};
	for (let i = 0; i < argv.length; i++) i += readOption(argv, i, opts);
	if (opts.archive && opts.branch === undefined)
		throw new Error("--archive needs --branch");
	return opts;
}

/** Reads the option at `argv[i]` into `opts`; returns how many values it took. */
function readOption(argv, i, opts) {
	if (argv[i] === "--archive") {
		opts.archive = true;
		return 0;
	}
	if (argv[i] !== "--branch") throw new Error(`unknown option: ${argv[i]}`);
	const value = argv[i + 1];
	if (missingValue(value)) throw new Error("--branch needs a branch name");
	opts.branch = value;
	return 1;
}

const linesText = (lines) => (lines.length > 0 ? `${lines.join("\n")}\n` : "");

/** Rewrites the log file `file` to hold only `rest`, through a temp file renamed over
    it (unique per process, S26 revision 1); a shard left empty is removed. */
function rewriteLogFile(file, rest, isShard) {
	if (isShard && rest.length === 0) {
		unlinkSync(file);
		return;
	}
	const next = `${file}.${process.pid}.tmp`;
	writeFileSync(next, linesText(rest));
	renameSync(next, file);
}

/** Moves `branch`'s lines from every log file to `cycles-archive.jsonl` beside them
    (S26, D36); other and unreadable lines stay in order. Every file's lines are
    appended to the archive before any file is rewritten, so a crash in between
    duplicates, never loses. */
function archiveBranch(commonDir, branch) {
	const archive = resolve(commonDir, "odin", "cycles-archive.jsonl");
	const legacy = cycleLogPath(commonDir);
	const splits = cycleLogFiles(commonDir).map((file) => ({
		file,
		...splitBranchLines(readCycleFile(file), branch),
	}));
	const own = splits.flatMap((split) => split.own);
	if (own.length > 0) {
		appendFileSync(archive, linesText(own));
		for (const { file, own: moved, rest } of splits)
			if (moved.length > 0) rewriteLogFile(file, rest, file !== legacy);
	}
	return `archived: ${own.length} line(s) of ${branch} to ${archive}\n`;
}

/** The branch checked out at `cwd`, null when HEAD is detached. */
const currentBranch = (cwd) =>
	orThrow(readHeadBranch(gitOut(cwd, ["symbolic-ref", "--quiet", "HEAD"])))
		.branch;

/** The absolute git common dir of the repository `cwd` is in; throws a broken detail
    when `cwd` is in no repository or git refused it. */
export function cycleCommonAt(cwd) {
	const repo = orThrow(
		readCommonDir(
			gitOut(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"]),
			cwd,
		),
	);
	if (repo.outside) throw new Error(`not a git repository: ${cwd}`);
	return repo.common;
}

/** The reader's stdout for `argv` run in `cwd`, without the logs' paths when `hidesPaths`;
    throws a broken detail. */
export function runCli(argv, cwd, hidesPaths = false) {
	const opts = parseArgs(argv);
	const common = cycleCommonAt(cwd);
	const branch =
		opts.branch === undefined
			? currentBranch(cwd)
			: opts.branch === DETACHED
				? null
				: opts.branch;
	if (opts.archive) return archiveBranch(common, branch);
	return `${summarise(readAllCycleLogs(common), branch, hidesPaths).join("\n")}\n`;
}

if (isMain(import.meta.url)) {
	try {
		process.stdout.write(runCli(process.argv.slice(2), process.cwd()));
	} catch (err) {
		process.stderr.write(`cycles: broken: ${err?.message ?? err}\n`);
		process.exitCode = 2;
	}
}
