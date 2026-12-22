// spawn-tree.mjs — spawnToolSync's timed launch: the tool runs under a small Node
// launcher that owns the timer and can stop the tool's whole process tree.
//
//   import { spawnTree } from "./spawn-tree.mjs";
//   const res = spawnTree(file, args, options, { verbatim: false, name: bin });
//
// Why a launcher: spawnSync's own timeout (and its maxBuffer limit) kills only the
// direct child, so a tool's children (a test runner's web server, pnpm's node) kept
// running and writing after the call returned.
//   - Linux/macOS: the tool stays in the caller's process group (never detached), so a
//     Ctrl-C, SIGTERM or SIGKILL to that group reaches the tool and everything under it
//     directly, even with the launcher gone. On a timeout or output over `maxBuffer` the
//     launcher walks the process table (process-tree.mjs) for the tool's descendants and
//     sends them SIGTERM, then SIGKILL after a short grace; a table it cannot read is a
//     failed kill, never a quiet kill of the tool alone, and so is a process still seen
//     after SIGKILL. A SIGINT, SIGTERM or SIGHUP to the launcher is not passed on (a
//     group Ctrl-C already reached the tool, and a second one means "quit now" to
//     vitest, jest or npm): the tool gets 2 s to end, then its tree is stopped, and the
//     launcher ends by the same signal. Limit: a process that daemonises (double-forks to init) before the walk is
//     out of reach.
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
import { fileURLToPath } from "node:url";
import { stopTree } from "./process-tree.mjs";

const windows = () => process.platform === "win32";

const LAUNCHER = fileURLToPath(
	new URL("./spawn-tree-launcher.mjs", import.meta.url),
);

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
			: `${windows() ? "taskkill" : "stopping the process tree"} failed (${error ?? `exit ${String(status)}`})`,
});

/** Stops the process `pid` and everything under it, while `pid` still runs:
    `{ pid, ok, detail }`. spawnTree uses it once its launcher is gone, and `odin queue`
    (src/queue-launch.ts) for the command it runs. */
export const killTreeAt = (pid) => {
	if (!windows()) {
		const { status, error } = stopTree(pid);
		return treeResult(pid, status, error);
	}
	const res = spawnSync(taskkillPath(), ["/PID", String(pid), "/T", "/F"], {
		timeout: 10_000,
		windowsHide: true,
		stdio: "ignore",
	});
	return treeResult(pid, res.status, res.error?.code ?? null);
};

/** The launcher's argv for `file args`. */
const launcherArgv = (file, args, options, verbatim) => [
	LAUNCHER,
	String(options.timeout),
	String(options.maxBuffer ?? DEFAULT_MAX_BUFFER),
	...firstThreeStdio(options.stdio)
		.slice(1)
		.map((entry) => (entry === "pipe" ? "1" : "0")),
	...(windows() ? [taskkillPath(), verbatim ? "1" : "0"] : []),
	file,
	...args,
];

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
