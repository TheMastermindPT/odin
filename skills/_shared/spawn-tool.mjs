// spawn-tool.mjs — launch an external tool (ast-grep, rg, git, ...) with Node built-ins only.
//
//   import { spawnToolSync } from "./spawn-tool.mjs";
//   const res = spawnToolSync("ast-grep", ["run", "--pattern", "() => $B"], { encoding: "utf-8" });
//
// Same result shape as spawnSync (status, signal, stdout, stderr, error). Never a raw shell:
//   - Linux/macOS: spawnSync(bin, args, { shell: false }).
//   - Windows: `bin` is looked up the way cmd.exe does (each PATH dir, each PATHEXT
//     extension; the current directory is NOT searched, so a scanned repo cannot plant a
//     tool). A .exe/.com runs directly. Anything else (an npm .cmd/.bat shim) runs through
//     `cmd.exe /d /e:on /v:off /s /c "<line>"` with every argument quoted and
//     caret-escaped TWICE: once for the cmd.exe that starts the shim, once for the shim's
//     own `%*` re-parse. Without that a `>` in a pattern becomes a redirect that writes a
//     file into the scanned repo. A `%` cannot be escaped with a caret: it is followed by
//     an empty text instead (literalPercent). The two switches set what this needs,
//     whatever the computer's own settings are. The tool's own path is quoted, so `%0`
//     inside a .cmd/.bat file holds the quotes too: a file that wants the bare path
//     reads `%~0`.
//   - With a `timeout`, on every system, the tool runs under a small Node launcher
//     (spawn-tree.mjs) that can stop its whole process tree on a timeout, on output over
//     `maxBuffer` and, on Linux/macOS, on a Ctrl-C; the result then carries
//     `killTree: { pid, ok, detail }`. Without a timeout the tool is a plain child.
//
// Three things cannot be launched and come back as `error` (never a silent success):
//   - no such tool: error.code "ENOENT", like spawnSync;
//   - an argument with a newline for a .cmd/.bat target: error.code NEWLINE_THROUGH_CMD.
//     cmd.exe ends the command line at the newline, so the rest of the argument and every
//     later one would be dropped;
//   - a line longer than cmd.exe takes (CMD_LINE_MAX) for a .cmd/.bat target: error.code
//     "ENAMETOOLONG", as for an .exe. cmd.exe itself would run nothing and exit 1, which
//     reads as the tool's own failure. Only this line is measured: a line that the shim
//     builds from it is the shim's own.
//
// The cmd.exe launch shape, the quoted command and the rule for `%` follow cross-spawn
// 7.1.2 (MIT, see NOTICE). The caret set is the one it uses for programs that are not
// batch files; for a .cmd/.bat file it relies on quotes alone, while this file escapes
// every argument twice with carets, as cross-spawn 7.0.6 did for npm shims. Backslash
// quoting is a linear version of https://qntm.org/cmd.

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
import { spawnTree } from "./spawn-tree.mjs";

/** error.code for an argument with a newline that would have to pass through cmd.exe. */
export const NEWLINE_THROUGH_CMD = "ECMDNEWLINE";

/** The most characters cmd.exe takes in its whole command line, its own name included. */
const CMD_LINE_MAX = 8191;
/** Kept free of it: a shim repeats the arguments in a line of its own, longer by the
    program and the script it names, and a failure there reads as the tool's own exit. */
const SHIM_ROOM = 300;

const DEFAULT_PATHEXT = ".COM;.EXE;.BAT;.CMD";
const DIRECT = /\.(?:exe|com)$/i;
// cmd.exe metacharacters, as escaped by cross-spawn (lib/util/escape.js); `%` has a rule
// of its own (literalPercent).
const CMD_META = /([()\][!^"`<>&|;, *?])/g;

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

/** `text` with every `%` kept as it is by cmd.exe: `%cd:~,%` is an empty part of the
    current folder's name, so no two `%` of the text are read as a pair. The last step:
    what it adds must not be escaped. cmd.exe replaces variables only in the line it is
    given, never in what a shim's `%*` stands for, so once is enough. */
const literalPercent = (text) => text.replaceAll("%", "%%cd:~,%");

/** The `/c` command line for a shim: the command in quotes, as one name (a file name
    holds no quote), every argument quoted and escaped twice (cmd.exe, then the shim's
    `%*`). */
const shimCommandLine = (file, args) =>
	literalPercent(
		[
			`"${normalize(file)}"`,
			...args.map((a) => caret(caret(quoteArgument(a)))),
		].join(" "),
	);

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

/** The launch of cmd.exe with `line`, which must be escaped already. */
const cmdLaunch = (line) => ({
	file: process.env.ComSpec || "cmd.exe",
	args: ["/d", "/e:on", "/v:off", "/s", "/c", `"${line}"`],
	verbatim: true,
});

/** Windows only: the launch of the program `file` (a full path to an .exe) with a
    cmd.exe between this process and it. Node ends a direct child when it ends itself;
    the child of that cmd.exe goes on. The program's own path is quoted like an argument:
    cmd.exe hands the line on as it is, and an .exe splits it at spaces. */
export const launchThroughCmd = (file, args) =>
	cmdLaunch(
		literalPercent(
			[normalize(file), ...args].map((a) => caret(quoteArgument(a))).join(" "),
		),
	);

/** `launch` of the shim `shim`, or the error when its line is too long for cmd.exe. */
const withinCmdLimit = (launch, shim) => {
	const { length } = [launch.file, ...launch.args].join(" ");
	if (length <= CMD_LINE_MAX - SHIM_ROOM) return launch;
	return {
		error: launchError(
			`${shim} runs through cmd.exe, which takes a command line of at most ${CMD_LINE_MAX} characters; this one has ${length}, and the shim adds its own`,
			{ code: "ENAMETOOLONG", path: shim },
		),
	};
};

/** How to start `bin`: `{ file, args, verbatim }` for spawn or spawnSync (`verbatim` is
    `windowsVerbatimArguments`), or `{ error }` when it cannot be launched; see the file
    header for the Windows rules. */
export function toolLaunch(bin, args, options = {}) {
	if (process.platform !== "win32") return { file: bin, args, verbatim: false };
	const file = resolveCommand(bin, options);
	if (!file)
		return {
			error: launchError(`spawnSync ${bin} ENOENT`, {
				code: "ENOENT",
				errno: -4058,
				syscall: `spawnSync ${bin}`,
				path: bin,
				spawnargs: args,
			}),
		};
	if (DIRECT.test(file)) return { file, args, verbatim: false };
	if (args.some((a) => /[\r\n]/.test(String(a))))
		return {
			error: launchError(
				`${bin} resolves to ${file}, which runs through cmd.exe, and cmd.exe cuts an argument at a newline`,
				{ code: NEWLINE_THROUGH_CMD, path: file, spawnargs: args },
			),
		};
	return withinCmdLimit(cmdLaunch(shimCommandLine(file, args)), file);
}

/** spawnSync for an external tool; see the file header for the Windows rules. */
export function spawnToolSync(bin, args = [], options = {}) {
	const launch = toolLaunch(bin, args, options);
	if (launch.error) return notLaunched(launch.error, options);
	const { file, verbatim } = launch;
	if (options.timeout > 0)
		return spawnTree(file, launch.args, options, { verbatim, name: file });
	return spawnSync(file, launch.args, {
		...options,
		shell: false,
		...(verbatim ? { windowsVerbatimArguments: true } : {}),
	});
}
