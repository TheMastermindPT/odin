// spawn-tree.mjs — spawnToolSync's timed launch: the tool runs under a small Node
// launcher that owns the timer and can stop the tool's whole process tree.
//
//   import { spawnTree } from "./spawn-tree.mjs";
//   const res = spawnTree(file, args, options, { verbatim: false, name: bin });
//
// Why a launcher: spawnSync's own timeout (and its maxBuffer limit) kills only the
// direct child, so a tool's children (a test runner's web server, pnpm's node) kept
// running and writing after the call returned.
//   - Linux/macOS: the launcher stays in the caller's process group, so a Ctrl-C reaches
//     it; the tool starts in a group of its own. On a timeout the launcher kills that
//     group (SIGKILL); on SIGINT, SIGTERM or SIGHUP it sends the group SIGTERM, then
//     SIGKILL once the tool is gone or after a short grace, and ends by the same signal.
//     A tool's child that starts a process group of its own is out of reach: it relies
//     on the tool's own cleanup.
//   - Windows: Node puts a child in a job that dies with its parent, but the tool under a
//     shim's cmd.exe breaks away, and once the tool is gone `taskkill /T` can no longer
//     find its children. So on a timeout the launcher runs `taskkill /PID <tool> /T /F`
//     while the tool is still alive.
// The tool's stdin is the launcher's. A stdout or stderr the caller pipes is relayed by
// the launcher and counted against `maxBuffer` (stdout and stderr together, as
// spawnSync counts them): past it the launcher stops the tree and the call ends with
// ENOBUFS. Any other stdio entry is inherited unchanged. The launcher exits with the
// tool's code, or by the tool's signal. On fd 3 it reports the tool's pid first, then
// how the run ended; when the launcher itself never answers, the caller stops the tree
// by that pid. Either way a stopped tree comes back as
// `killTree: { pid, ok, detail }`.

import { spawnSync } from "node:child_process";
import { join } from "node:path";

const windows = () => process.platform === "win32";

// The launchers' shared start. argv: the timeout in ms, the output limit in bytes, "1"
// for each of stdout and stderr the caller reads through a pipe, then the launcher's
// own arguments. `report` writes one JSON line on fd 3.
const HEAD = [
	'const { spawn, spawnSync } = require("node:child_process");',
	'const { writeSync } = require("node:fs");',
	'const { constants } = require("node:os");',
	"const [ms, limit, out, err, ...rest] = process.argv.slice(1);",
	"const report = (fields) => writeSync(3, `${JSON.stringify(fields)}\n`);",
	"const wait = Math.min(Number(ms), 2147483647);",
	'const stdio = ["inherit", out === "1" ? "pipe" : "inherit", err === "1" ? "pipe" : "inherit"];',
];

// The launchers' shared end, once `child`, `killTree` and `exitLike` exist. A piped
// stream is relayed and counted here (stdout and stderr together, as spawnSync counts
// them): past the limit the launcher stops the tree itself. On Windows a launcher the
// caller's spawnSync killed would take the tool's job down with it while the tool's
// children (broken away from that job) keep running.
const TAIL = [
	"const pid = child.pid ?? null;",
	"if (pid !== null) report({ pid });",
	"let ended = false;",
	"const finish = (fields) => {",
	"\tif (ended) return false;",
	"\tended = true;",
	"\tclearTimeout(timer);",
	"\treport(fields);",
	"\treturn true;",
	"};",
	"const timer = setTimeout(() => { if (finish({ timedOut: true, ...killTree() })) process.exit(1); }, wait);",
	"let size = 0;",
	"const relay = (stream, fd) => {",
	'\tstream?.on("data", (chunk) => {',
	"\t\tif (ended) return;",
	"\t\tconst room = Number(limit) - size;",
	"\t\tsize += chunk.length;",
	"\t\tif (size <= Number(limit)) return writeSync(fd, chunk);",
	"\t\tif (room > 0) writeSync(fd, chunk.subarray(0, room));",
	"\t\tif (finish({ timedOut: false, overflow: true, ...killTree() })) process.exit(1);",
	"\t});",
	"};",
	"relay(child.stdout, 1);",
	"relay(child.stderr, 2);",
	'child.on("error", (error) => { if (finish({ timedOut: false, spawnError: error.code ?? "error", errno: error.errno ?? null })) process.exit(1); });',
	'child.on("close", (code, signal) => { if (finish({ timedOut: false })) exitLike(code, signal); });',
];

// POSIX. Own arguments: the file and its arguments. The tool gets a process group of
// its own; SIGINT, SIGTERM or SIGHUP to the launcher (a Ctrl-C reaches it in the
// caller's group) sends that group SIGTERM, then SIGKILL once the tool is gone or after
// a short grace, and the launcher ends by the same signal.
const POSIX_LAUNCHER = [
	...HEAD,
	"const [file, ...args] = rest;",
	"const child = spawn(file, args, { stdio, detached: true });",
	"const signalGroup = (signal) => {",
	"\ttry { process.kill(-child.pid, signal); return null; }",
	'\tcatch (error) { return error.code === "ESRCH" ? null : (error.code ?? "error"); }',
	"};",
	"const killTree = () => {",
	'\tconst error = signalGroup("SIGKILL");',
	"\treturn { pid: child.pid, status: error ? null : 0, error };",
	"};",
	// Ends this launcher by `signal`; a signal Node ignores (SIGPIPE) falls back to the
	// shell's 128 + n.
	"const raise = (signal) => {",
	"\tprocess.removeAllListeners(signal);",
	"\tprocess.kill(process.pid, signal);",
	"\tsetTimeout(() => process.exit(128 + (constants.signals[signal] ?? 0)), 1000);",
	"};",
	"let stopping = null;",
	"const exitLike = (code, signal) => {",
	"\tif (stopping) { killTree(); return raise(stopping); }",
	"\tif (signal) return raise(signal);",
	"\tprocess.exit(code ?? 1);",
	"};",
	"const stop = (signal) => {",
	"\tif (stopping) return;",
	"\tstopping = signal;",
	"\tclearTimeout(timer);",
	'\tsignalGroup("SIGTERM");',
	"\tsetTimeout(() => { killTree(); raise(signal); }, 2000);",
	"};",
	'for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, stop);',
	...TAIL,
].join("\n");

// Windows. Own arguments: taskkill's path, "1" for a verbatim command line (cmd.exe's
// /c line), the file and its arguments.
const WINDOWS_LAUNCHER = [
	...HEAD,
	"const [taskkill, verbatim, file, ...args] = rest;",
	'const child = spawn(file, args, { stdio, windowsVerbatimArguments: verbatim === "1", windowsHide: true });',
	"const killTree = () => {",
	"\tconst pid = child.pid ?? null;",
	'\tconst res = pid === null ? { status: null, error: { code: "ENOPID" } } : spawnSync(taskkill, ["/PID", String(pid), "/T", "/F"], { timeout: 10000, windowsHide: true, stdio: "ignore" });',
	"\treturn { pid, status: res.status, error: res.error?.code ?? null };",
	"};",
	"const exitLike = (code) => process.exit(code ?? 1);",
	...TAIL,
].join("\n");

// The outer spawnSync's own timeout: only a net for a launcher that never answers.
const LAUNCHER_GRACE_MS = 20_000;
const UV_ETIMEDOUT = -4039;
const UV_ENOBUFS = -4060;
// Bytes of fd 3 reports the outer spawnSync allows beyond the caller's maxBuffer.
const REPORT_ROOM = 4096;
// spawnSync's own default `maxBuffer`.
const DEFAULT_MAX_BUFFER = 1024 * 1024;

const taskkillPath = () =>
	join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");

const launchError = (message, fields) =>
	Object.assign(new Error(message), fields);

/** The first three stdio entries of `stdio` (spawnSync's forms), each "pipe" by default. */
const firstThreeStdio = (stdio) =>
	typeof stdio === "string"
		? [stdio, stdio, stdio]
		: [0, 1, 2].map((i) => stdio?.[i] ?? "pipe");

/** The launcher's fd 3 lines: `{ pid, end }`, each null when it gave none that parses. */
const launcherReports = (res) => {
	const reports = String(res.output?.[3] ?? "")
		.split("\n")
		.flatMap((line) => {
			try {
				const report = JSON.parse(line);
				return typeof report === "object" && report !== null ? [report] : [];
			} catch {
				return [];
			}
		});
	return {
		pid: reports.find((r) => typeof r.pid === "number")?.pid ?? null,
		end: reports.find((r) => "timedOut" in r) ?? null,
	};
};

/** `{ pid, ok, detail }` of a tree kill whose status is 0 when it worked. */
const treeResult = (pid, status, error) => ({
	pid,
	ok: status === 0,
	detail:
		status === 0
			? null
			: `${windows() ? "taskkill" : "kill of the process group"} failed (${error ?? `exit ${String(status)}`})`,
});

/** Stops the tree of the tool at `pid` from the caller, once its launcher is gone. */
const killTreeAt = (pid) => {
	if (windows()) {
		const res = spawnSync(taskkillPath(), ["/PID", String(pid), "/T", "/F"], {
			timeout: 10_000,
			windowsHide: true,
			stdio: "ignore",
		});
		return treeResult(pid, res.status, res.error?.code ?? null);
	}
	try {
		process.kill(-pid, "SIGKILL");
		return treeResult(pid, 0, null);
	} catch (error) {
		return treeResult(
			pid,
			error.code === "ESRCH" ? 0 : null,
			error.code ?? "error",
		);
	}
};

/** The launcher's argv (after `node -e <script>`) for `file args`. */
const launcherArgv = (file, args, options, verbatim) => {
	const head = [
		String(options.timeout),
		String(options.maxBuffer ?? DEFAULT_MAX_BUFFER),
		...firstThreeStdio(options.stdio)
			.slice(1)
			.map((entry) => (entry === "pipe" ? "1" : "0")),
	];
	return windows()
		? [
				"-e",
				WINDOWS_LAUNCHER,
				...head,
				taskkillPath(),
				verbatim ? "1" : "0",
				file,
				...args,
			]
		: ["-e", POSIX_LAUNCHER, ...head, file, ...args];
};

/** The result of a launcher that could not start the tool: spawnSync's error shape. */
const notStarted = (result, end, name, args) => ({
	...result,
	status: null,
	error: launchError(`spawnSync ${name} ${end.spawnError}`, {
		code: end.spawnError,
		errno: end.errno ?? undefined,
		syscall: `spawnSync ${name}`,
		path: name,
		spawnargs: args,
	}),
});

/** The result of a launcher that stopped the tool (`code` ETIMEDOUT, or ENOBUFS for
    output past the limit), as spawnSync reports one (status null, the kill signal,
    the error) plus `killTree`. */
const stopped = (result, end, { name, options, code, errno }) => ({
	...result,
	status: null,
	signal: options.killSignal ?? "SIGTERM",
	error: launchError(`spawnSync ${name} ${code}`, {
		code,
		errno,
		syscall: `spawnSync ${name}`,
		path: name,
	}),
	killTree: treeResult(end.pid, end.status, end.error),
});

/** spawnSync of `file args` (`options.timeout` > 0) through the launcher: spawnSync's
    own result shape, plus `killTree` when the tree was stopped. `verbatim` passes the
    arguments to Windows unquoted (cmd.exe's /c line); `name` is the tool as the caller
    named it, for errors. Never throws for a failed tree kill. */
export const spawnTree = (
	file,
	args,
	options,
	{ verbatim = false, name = file } = {},
) => {
	const res = spawnSync(
		process.execPath,
		launcherArgv(file, args, options, verbatim),
		{
			...options,
			timeout: options.timeout + LAUNCHER_GRACE_MS,
			// Room for the fd 3 reports, which spawnSync counts with the output.
			maxBuffer: (options.maxBuffer ?? DEFAULT_MAX_BUFFER) + REPORT_ROOM,
			stdio: [...firstThreeStdio(options.stdio), "pipe"],
			shell: false,
		},
	);
	const result = { ...res, output: res.output?.slice(0, 3) ?? null };
	return endedAs(result, launcherReports(res), { name, args, options });
};

// How a launcher's report ends a call: the error code and errno it stands for.
const STOPS = {
	timedOut: { code: "ETIMEDOUT", errno: UV_ETIMEDOUT },
	overflow: { code: "ENOBUFS", errno: UV_ENOBUFS },
};

/** The call's result from the launcher's `{ pid, end }` reports. */
const endedAs = (result, { pid, end }, { name, args, options }) => {
	if (end?.spawnError) return notStarted(result, end, name, args);
	const stop = Object.keys(STOPS).find((key) => end?.[key]);
	if (stop) return stopped(result, end, { name, options, ...STOPS[stop] });
	if (result.error && pid !== null)
		return { ...result, killTree: killTreeAt(pid) };
	return result;
};
