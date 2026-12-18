// process-tree.mjs — the descendants of a process on Linux and macOS, and stopping them.
//
//   import { stopTree } from "./process-tree.mjs";
//   const { status, error } = stopTree(pid); // status 0 when the walk worked
//
// The process table comes from /proc on Linux and from /bin/ps (absolute, never a PATH
// search) elsewhere. A table that cannot be read throws: a caller never falls back to a
// kill of the direct child alone without saying so. Limit: a process that daemonises
// (double-forks to init) before the walk is no longer a descendant and is not found.
// Each process is known by its pid and start time, so a pid the system reused in the
// meantime is never signalled as the old process.

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const PS = "/bin/ps";
const GRACE_MS = 500;
// How long processes get to go once SIGKILL is sent, before one still seen is reported.
const KILL_SETTLE_MS = 1000;
const POLL_MS = 100;

/** A process table entry: its parent, its start time and whether it is a zombie. */
const entry = (ppid, start, state) => ({
	ppid,
	start,
	zombie: state.startsWith("Z"),
});

/** `pid → entry` from /proc, skipping a process that ends while it is read. */
const procTable = () => {
	const table = new Map();
	for (const name of readdirSync("/proc")) {
		if (!/^\d+$/.test(name)) continue;
		let stat;
		try {
			stat = readFileSync(`/proc/${name}/stat`, "utf-8");
		} catch {
			continue;
		}
		// After the command name (which may hold spaces and parentheses) come field 3
		// (state), 4 (ppid) ... 22 (start time).
		const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
		table.set(Number(name), entry(Number(fields[1]), fields[19], fields[0]));
	}
	return table;
};

/** `pid → entry` from /bin/ps; throws when it cannot run or fails. */
const psTable = () => {
	const res = spawnSync(PS, ["-A", "-o", "pid=,ppid=,stat=,lstart="], {
		encoding: "utf-8",
		timeout: 10_000,
	});
	if (res.error || res.status !== 0)
		throw new Error(
			`${PS} failed (${res.error?.code ?? `exit ${String(res.status)}`})`,
		);
	const table = new Map();
	for (const line of res.stdout.split("\n")) {
		const [pid, ppid, state = "", ...start] = line.trim().split(/\s+/);
		if (/^\d+$/.test(pid) && /^\d+$/.test(ppid))
			table.set(Number(pid), entry(Number(ppid), start.join(" "), state));
	}
	return table;
};

/** Every process as `pid → { ppid, start, zombie }`; throws when the table cannot be
    read. */
export const processTable = () =>
	process.platform === "linux" ? procTable() : psTable();

/** `parent → [children]` of `table`. */
const childrenOf = (table) => {
	const children = new Map();
	for (const [child, { ppid }] of table) {
		children.set(ppid, [...(children.get(ppid) ?? []), child]);
	}
	return children;
};

/** The descendants of `pid` in `table`, nearest first. */
export const descendantsOf = (pid, table) => {
	const children = childrenOf(table);
	const found = new Set();
	const queue = [pid];
	while (queue.length > 0) {
		const fresh = (children.get(queue.shift()) ?? []).filter(
			(child) => child !== pid && !found.has(child),
		);
		for (const child of fresh) found.add(child);
		queue.push(...fresh);
	}
	return [...found];
};

/** Sends `signal` to each of `pids`; one already gone is skipped. */
const signalAll = (pids, signal) => {
	for (const pid of pids) {
		try {
			process.kill(pid, signal);
		} catch {
			/* gone already, or never ours */
		}
	}
};

const sleepSync = (ms) =>
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** `pid` and its descendants in `table` that are in it, as `pid → start`. */
const treeIn = (pid, table) =>
	new Map(
		[pid, ...descendantsOf(pid, table)]
			.filter((member) => table.has(member))
			.map((member) => [member, table.get(member).start]),
	);

/** The pids of `known` (`pid → start`) that `table` still holds as the same process
    (same start time). */
const stillThere = (known, table) =>
	[...known].filter(([pid, start]) => table.get(pid)?.start === start);

/** Members of `known` still the same process in a fresh walk, and their descendants
    in it: the ones a SIGKILL may go to. */
const killable = (known, table) => {
	const kill = new Map();
	for (const [pid] of stillThere(known, table)) {
		for (const [member, start] of treeIn(pid, table)) kill.set(member, start);
	}
	return kill;
};

/** The pids of `killed` still running (not zombies) after SIGKILL, polled for a short
    while. */
const survivors = (killed, table, sleep) => {
	let left = [];
	for (let waited = 0; waited <= KILL_SETTLE_MS; waited += POLL_MS) {
		const now = table();
		left = stillThere(killed, now)
			.map(([pid]) => pid)
			.filter((pid) => !now.get(pid).zombie);
		if (left.length === 0) return left;
		sleep(POLL_MS);
	}
	return left;
};

const failed = (pid, error) => ({ pid, status: null, error });

/** Stops `pid` and its descendants: SIGTERM, a short grace, a fresh walk, then SIGKILL
    to each process of the first walk still the same process (pid and start time) and
    its descendants now. `{ pid, status, error }`: status 0 when every one is gone; null
    with the reason when the table could not be read (`pid` itself is then still
    killed) or a process was still running after SIGKILL. `send` stands in for the
    signals in tests. */
export const stopTree = (
	pid,
	{
		table = processTable,
		graceMs = GRACE_MS,
		sleep = sleepSync,
		send = signalAll,
	} = {},
) => {
	try {
		const tree = treeIn(pid, table());
		send(tree.keys(), "SIGTERM");
		sleep(graceMs);
		const kill = killable(tree, table());
		send(kill.keys(), "SIGKILL");
		const left = survivors(kill, table, sleep);
		return left.length === 0
			? { pid, status: 0, error: null }
			: failed(pid, `still running after SIGKILL: ${left.join(", ")}`);
	} catch (error) {
		send([pid], "SIGKILL");
		return failed(pid, error.message);
	}
};
