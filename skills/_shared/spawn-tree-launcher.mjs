// spawn-tree-launcher.mjs — the launcher spawn-tree.mjs runs a timed tool under; see
// that file for why. Not for direct use.
//
// argv: the timeout in ms, the output limit in bytes, "1" for each of stdout and stderr
// the caller reads through a pipe, then on Windows taskkill's path and "1" for a
// verbatim command line (cmd.exe's /c line), then the file and its arguments. On fd 3 it
// writes one JSON line with the tool's pid, then one with how the run ended.

import { spawn, spawnSync } from "node:child_process";
import { writeSync } from "node:fs";
import { constants } from "node:os";
import { forwardSignal, signalAll, stopTree } from "./process-tree.mjs";

const windows = process.platform === "win32";
const [ms, limit, out, err, ...rest] = process.argv.slice(2);
const [taskkill, verbatim, file, ...args] = windows
	? rest
	: [null, "0", ...rest];

const report = (fields) => writeSync(3, `${JSON.stringify(fields)}\n`);
const wait = Math.min(Number(ms), 2_147_483_647);
const stdio = [
	"inherit",
	out === "1" ? "pipe" : "inherit",
	err === "1" ? "pipe" : "inherit",
];

// No `detached`: on POSIX the tool and everything under it stay in the caller's process
// group, so a Ctrl-C, SIGTERM or SIGKILL to that group reaches them all directly.
const child = spawn(file, args, {
	stdio,
	windowsVerbatimArguments: verbatim === "1",
	windowsHide: true,
});
const pid = child.pid ?? null;
if (pid !== null) report({ pid });

/** `{ pid, status, error }` of `taskkill /T /F` on the tool. */
const taskkillTree = () => {
	const res = spawnSync(taskkill, ["/PID", String(pid), "/T", "/F"], {
		timeout: 10_000,
		windowsHide: true,
		stdio: "ignore",
	});
	return { pid, status: res.status, error: res.error?.code ?? null };
};

/** Stops the tool and its descendants: taskkill on Windows, a process-table walk
    elsewhere. */
const killTree = () => {
	if (pid === null) return { pid, status: null, error: "ENOPID" };
	return windows ? taskkillTree() : stopTree(pid);
};

/** Ends this launcher by `signal`; a signal Node ignores (SIGPIPE) falls back to the
    shell's 128 + n. */
const raise = (signal) => {
	process.removeAllListeners(signal);
	process.kill(process.pid, signal);
	setTimeout(() => process.exit(128 + (constants.signals[signal] ?? 0)), 1000);
};

let ended = false;
const finish = (fields) => {
	if (ended) return false;
	ended = true;
	clearTimeout(timer);
	report(fields);
	return true;
};

const timer = setTimeout(() => {
	if (finish({ timedOut: true, ...killTree() })) process.exit(1);
}, wait);

// A signal sent to this launcher alone (a group signal reaches the tool anyway) goes on
// to the tool's tree; the tool gets a short grace, then the tree is stopped, and the
// launcher ends by the same signal.
let stopping = null;
let signalled = new Set();
const stop = (signal) => {
	if (stopping || pid === null) return;
	stopping = signal;
	clearTimeout(timer);
	signalled = forwardSignal(pid, signal);
	setTimeout(() => {
		killTree();
		raise(signal);
	}, 2000);
};
if (!windows) {
	for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"])
		process.on(signal, stop);
}

const exitLike = (code, signal) => {
	if (stopping) {
		signalAll(signalled, "SIGKILL");
		return raise(stopping);
	}
	if (signal) return raise(signal);
	process.exit(code ?? 1);
};

// A piped stream is relayed and counted here (stdout and stderr together, as spawnSync
// counts them): past the limit the launcher stops the tree itself.
let size = 0;
const relay = (stream, fd) => {
	stream?.on("data", (chunk) => {
		if (ended) return;
		const room = Number(limit) - size;
		size += chunk.length;
		if (size <= Number(limit)) return writeSync(fd, chunk);
		if (room > 0) writeSync(fd, chunk.subarray(0, room));
		if (finish({ timedOut: false, overflow: true, ...killTree() }))
			process.exit(1);
	});
};
relay(child.stdout, 1);
relay(child.stderr, 2);

child.on("error", (error) => {
	const fields = {
		timedOut: false,
		spawnError: error.code ?? "error",
		errno: error.errno ?? null,
	};
	if (finish(fields)) process.exit(1);
});
child.on("close", (code, signal) => {
	if (finish({ timedOut: false })) exitLike(code, signal);
});
