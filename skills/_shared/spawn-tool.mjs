// spawn-tool.mjs — launch an external tool (ast-grep, rg, git, ...) with Node built-ins only.
//
//   import { spawnToolSync } from "./spawn-tool.mjs";
//   const res = spawnToolSync("ast-grep", ["run", "--pattern", "() => $B"], { encoding: "utf-8" });
//
// Same result shape as spawnSync (status, signal, stdout, stderr, error). Never a raw shell:
//   - Linux/macOS: plain spawnSync(bin, args, { shell: false }).
//   - Windows: `bin` is looked up the way cmd.exe does (each PATH dir, each PATHEXT
//     extension; the current directory is NOT searched, so a scanned repo cannot plant a
//     tool). A .exe/.com runs directly. Anything else (an npm .cmd/.bat shim) runs through
//     `cmd.exe /d /s /c "<line>"` with every argument quoted and caret-escaped TWICE: once
//     for the cmd.exe that starts the shim, once for the shim's own `%*` re-parse. Without
//     that a `>` in a pattern becomes a redirect that writes a file into the scanned repo.
//     With a `timeout`, the tool (a .exe, or a shim's cmd.exe) runs under a small node
//     launcher, so a timeout can take the whole tree down with taskkill (spawnTree).
//   - With a `timeout` on Linux/macOS the tool runs in its own process group, killed
//     whole on a timeout (spawnPosix).
//   Either way a timed-out result carries `killTree: { pid, ok, detail }`.
//
// Two things cannot be launched and come back as `error` (never a silent success):
//   - no such tool: error.code "ENOENT", like spawnSync;
//   - an argument with a newline for a .cmd/.bat target: error.code NEWLINE_THROUGH_CMD.
//     cmd.exe ends the command line at the newline, so the rest of the argument and every
//     later one would be dropped.
//
// The cmd.exe launch shape and the caret set follow cross-spawn 7.0.6 (MIT, see NOTICE);
// backslash quoting is a linear version of https://qntm.org/cmd (cross-spawn 7.0.6 gets
// two or more backslashes before a quote or at the end of an argument wrong).

import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import {
	delimiter,
	extname,
	isAbsolute,
	join,
	normalize,
	resolve,
} from "node:path";

/** error.code for an argument with a newline that would have to pass through cmd.exe. */
export const NEWLINE_THROUGH_CMD = "ECMDNEWLINE";

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const DIRECT = /\.(?:exe|com)$/i;
// cmd.exe metacharacters, as escaped by cross-spawn (lib/util/escape.js).
const CMD_META = /([()\][%!^"`<>&|;, *?])/g;

/** The value of `name` (upper case) in `env`: the exact key first, else any spelling of
    it (Windows keeps PATH as `Path`). */
const envValue = (env, name) => {
	if (env[name] !== undefined) return env[name];
	const key = Object.keys(env).find((k) => k.toUpperCase() === name);
	return key === undefined ? undefined : env[key];
};

const isFile = (p) => {
	try {
		return statSync(p).isFile();
	} catch {
		return false;
	}
};

/** Windows only: the file cmd.exe would run for `bin`, or "" when there is none.
    `options.env` (else process.env) supplies PATH and PATHEXT; `options.cwd` anchors a
    relative path such as `.\tool`. On other systems `bin` comes back unchanged. */
export function resolveCommand(bin, options = {}) {
	if (process.platform !== "win32") return bin;
	const env = options.env ?? process.env;
	const exts = (envValue(env, "PATHEXT") || DEFAULT_PATHEXT)
		.split(";")
		.filter(Boolean)
		.map((e) => e.toLowerCase());
	const names = exts.includes(extname(bin).toLowerCase())
		? [bin]
		: exts.map((e) => `${bin}${e}`);
	if (isAbsolute(bin) || /[\\/]/.test(bin)) {
		const cwd = options.cwd ?? process.cwd();
		return names.map((n) => resolve(cwd, n)).find(isFile) ?? "";
	}
	const dirs = String(envValue(env, "PATH") ?? "")
		.split(";")
		.map((d) => d.replace(/^"(.*)"$/, "$1"))
		.filter(Boolean);
	for (const dir of dirs) {
		const hit = names.map((n) => join(dir, n)).find(isFile);
		if (hit) return hit;
	}
	return "";
}

/** True when `p` is a file this process may run (X_OK), as execvp would take it. */
const isRunnable = (p) => {
	if (!isFile(p)) return false;
	try {
		accessSync(p, constants.X_OK);
		return true;
	} catch {
		return false;
	}
};

/** The file `bin` names on every OS, or "" when there is none: resolveCommand on
    Windows; elsewhere each PATH folder in turn (a name with a `/` is a path, anchored at
    `options.cwd`), and only a file this process may run (X_OK): a non-executable match
    is skipped. Only looks: nothing is run. */
export function findCommand(bin, options = {}) {
	if (process.platform === "win32") return resolveCommand(bin, options);
	if (bin.includes("/")) {
		const file = resolve(options.cwd ?? process.cwd(), bin);
		return isRunnable(file) ? file : "";
	}
	const env = options.env ?? process.env;
	return (
		String(envValue(env, "PATH") ?? "")
			.split(delimiter)
			.filter(Boolean)
			.map((dir) => join(dir, bin))
			.find(isRunnable) ?? ""
	);
}

/** One argument quoted for the Windows C runtime: 2n+1 backslashes before a quote, 2n at
    the end (it is followed by the closing quote), n anywhere else. */
const quoteArgument = (arg) => {
	let out = "";
	let slashes = 0;
	for (const ch of String(arg)) {
		if (ch === "\\") {
			slashes += 1;
			continue;
		}
		out +=
			ch === '"'
				? `${"\\".repeat(2 * slashes + 1)}"`
				: "\\".repeat(slashes) + ch;
		slashes = 0;
	}
	return `"${out}${"\\".repeat(2 * slashes)}"`;
};
const caret = (text) => text.replace(CMD_META, "^$1");

/** The `/c` command line for a shim: the command escaped once (cmd.exe reads it once),
    every argument quoted and escaped twice (cmd.exe, then the shim's `%*`). */
const shimCommandLine = (file, args) =>
	[
		caret(normalize(file)),
		...args.map((a) => caret(caret(quoteArgument(a)))),
	].join(" ");

/** A spawnSync-shaped result for a launch that never happened. */
const notLaunched = (error, options) => {
	const empty =
		options.encoding && options.encoding !== "buffer" ? "" : Buffer.alloc(0);
	return {
		pid: 0,
		output: [null, empty, empty],
		stdout: empty,
		stderr: empty,
		status: null,
		signal: null,
		error,
	};
};
const launchError = (message, fields) =>
	Object.assign(new Error(message), fields);

/** spawnSync for an external tool; see the file header for the Windows rules. */
export function spawnToolSync(bin, args = [], options = {}) {
	if (process.platform !== "win32") return spawnPosix(bin, args, options);
	const file = resolveCommand(bin, options);
	if (!file)
		return notLaunched(
			launchError(`spawnSync ${bin} ENOENT`, {
				code: "ENOENT",
				errno: -4058,
				syscall: `spawnSync ${bin}`,
				path: bin,
				spawnargs: args,
			}),
			options,
		);
	if (DIRECT.test(file))
		return options.timeout > 0
			? spawnTree(file, args, false, options)
			: spawnSync(file, args, { ...options, shell: false });
	if (args.some((a) => /[\r\n]/.test(String(a))))
		return notLaunched(
			launchError(
				`${bin} resolves to ${file}, which runs through cmd.exe, and cmd.exe cuts an argument at a newline`,
				{ code: NEWLINE_THROUGH_CMD, path: file, spawnargs: args },
			),
			options,
		);
	const comspec = process.env.ComSpec || "cmd.exe";
	const line = `"${shimCommandLine(file, args)}"`;
	if (options.timeout > 0)
		return spawnTree(comspec, ["/d", "/s", "/c", line], true, options);
	return spawnSync(comspec, ["/d", "/s", "/c", line], {
		...options,
		shell: false,
		windowsVerbatimArguments: true,
	});
}

// POSIX: with a timeout the tool starts in its own process group (detached), and a
// time-out kills that whole group, so the tool's own children (a test runner's web
// server, pnpm's node) never outlive the call. The price: a group of its own no longer
// gets the terminal's Ctrl-C, so the caller's timeout is what ends it.
const spawnPosix = (bin, args, options) => {
	if (!(options.timeout > 0))
		return spawnSync(bin, args, { ...options, shell: false });
	const res = spawnSync(bin, args, {
		...options,
		shell: false,
		detached: true,
	});
	if (res.error?.code !== "ETIMEDOUT" || !res.pid) return res;
	return { ...res, killTree: killGroup(res.pid) };
};

/** `{ pid, ok, detail }` of a SIGKILL to process group `pid`; a group already gone is
    ok, any other failure is not. */
const killGroup = (pid) => {
	try {
		process.kill(-pid, "SIGKILL");
		return { pid, ok: true, detail: null };
	} catch (error) {
		if (error.code === "ESRCH") return { pid, ok: true, detail: null };
		return {
			pid,
			ok: false,
			detail: `kill of process group failed (${error.code ?? error.message})`,
		};
	}
};

// Windows: a timed-out tool dies alone: the tool under it (pnpm, npm, node) keeps
// running, and once it is gone `taskkill /T` can no longer find its children. Nor can a
// parent that is killed hand the job on: Node puts cmd.exe in its own job, which kills
// cmd.exe with it, while the tool under cmd.exe breaks away. So a tool with a timeout (a
// .exe, or a shim's cmd.exe) runs under this launcher, which owns the timer: on time-out
// it runs `taskkill /PID <tool> /T /F` while the tool is still alive, reports on fd 3 and
// exits. Otherwise it exits with the tool's code. argv: the timeout in ms, taskkill's
// path, "1" for a verbatim command line (cmd.exe's /c line), the file and its arguments.
const TREE_LAUNCHER = [
	'const { spawn, spawnSync } = require("node:child_process");',
	'const { writeSync } = require("node:fs");',
	"const [ms, taskkill, verbatim, file, ...args] = process.argv.slice(1);",
	"const report = (fields) => writeSync(3, JSON.stringify(fields));",
	'const child = spawn(file, args, { stdio: "inherit", windowsVerbatimArguments: verbatim === "1", windowsHide: true });',
	"const timer = setTimeout(() => {",
	"\tconst pid = child.pid ?? null;",
	'\tconst res = pid === null ? { status: null, error: { code: "ENOPID" } } : spawnSync(taskkill, ["/PID", String(pid), "/T", "/F"], { timeout: 10000, windowsHide: true, stdio: "ignore" });',
	"\treport({ timedOut: true, pid, status: res.status, error: res.error?.code ?? null });",
	"\tprocess.exit(1);",
	"}, Number(ms));",
	'child.on("error", (error) => { clearTimeout(timer); report({ timedOut: false, spawnError: error.code ?? "error" }); process.exit(1); });',
	'child.on("exit", (code) => { clearTimeout(timer); report({ timedOut: false }); process.exit(code ?? 1); });',
].join("\n");

// The outer spawnSync's own timeout: only a net for a launcher that never answers.
const LAUNCHER_GRACE_MS = 20_000;
const UV_ETIMEDOUT = -4039;

/** The first three stdio entries of `stdio` (spawnSync's forms), each "pipe" by default. */
const firstThreeStdio = (stdio) =>
	typeof stdio === "string"
		? [stdio, stdio, stdio]
		: [0, 1, 2].map((i) => stdio?.[i] ?? "pipe");

/** The launcher's fd 3 report, or null when it gave none that parses. */
const launcherReport = (res) => {
	try {
		const report = JSON.parse(String(res.output?.[3] ?? ""));
		return typeof report === "object" && report !== null ? report : null;
	} catch {
		return null;
	}
};

/** The `killTree` of a time-out report: `{ pid, ok, detail }`, detail null when
    taskkill worked, else why not. */
const killTreeOf = (report) => ({
	pid: report.pid,
	ok: report.status === 0,
	detail:
		report.status === 0
			? null
			: `taskkill failed (${report.error ?? `exit ${String(report.status)}`})`,
});

/** spawnSync of `file` through TREE_LAUNCHER: spawnSync's own result shape, with a
    time-out as spawnSync reports one (status null, the kill signal, an ETIMEDOUT error)
    plus `killTree`. Never throws for a failed taskkill. */
const spawnTree = (file, args, verbatim, options) => {
	const taskkill = join(
		process.env.SystemRoot || "C:\\Windows",
		"System32",
		"taskkill.exe",
	);
	const argv = ["-e", TREE_LAUNCHER, String(options.timeout), taskkill];
	const res = spawnSync(
		process.execPath,
		[...argv, verbatim ? "1" : "0", file, ...args],
		{
			...options,
			timeout: options.timeout + LAUNCHER_GRACE_MS,
			stdio: [...firstThreeStdio(options.stdio), "pipe"],
			shell: false,
		},
	);
	const result = { ...res, output: res.output?.slice(0, 3) ?? null };
	const report = res.error ? null : launcherReport(res);
	if (report?.spawnError)
		return {
			...result,
			error: launchError(`spawnSync ${file} ${report.spawnError}`, {
				code: report.spawnError,
				path: file,
			}),
		};
	if (!report?.timedOut) return result;
	return {
		...result,
		status: null,
		signal: options.killSignal ?? "SIGTERM",
		error: launchError(`spawnSync ${file} ETIMEDOUT`, {
			code: "ETIMEDOUT",
			errno: UV_ETIMEDOUT,
			syscall: `spawnSync ${file}`,
			path: file,
		}),
		killTree: killTreeOf(report),
	};
};
