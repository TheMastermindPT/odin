// process-tree.mjs — the descendants of a process on Linux and macOS, and stopping them.
//
//   import { stopTree } from "./process-tree.mjs";
//   const { status, error } = stopTree(pid); // status 0 when the walk worked
//
// The process table comes from /proc on Linux and from /bin/ps (absolute, never a PATH
// search) elsewhere. A table that cannot be read throws: a caller never falls back to a
// kill of the direct child alone without saying so. Limit: a process that daemonises
// (double-forks to init) before the walk is no longer a descendant and is not found.

import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

const PS = "/bin/ps";
const GRACE_MS = 500;

/** `pid → ppid` from /proc, skipping a process that ends while it is read. */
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
		// After the command name (which may hold spaces and parentheses): state, ppid.
		const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
		table.set(Number(name), Number(fields[1]));
	}
	return table;
};

/** `pid → ppid` from /bin/ps; throws when it cannot run or fails. */
const psTable = () => {
	const res = spawnSync(PS, ["-A", "-o", "pid=,ppid="], {
		encoding: "utf-8",
		timeout: 10_000,
	});
	if (res.error || res.status !== 0)
		throw new Error(
			`${PS} failed (${res.error?.code ?? `exit ${String(res.status)}`})`,
		);
	const table = new Map();
	for (const line of res.stdout.split("\n")) {
		const [pid, ppid] = line.trim().split(/\s+/).map(Number);
		if (Number.isInteger(pid) && Number.isInteger(ppid)) table.set(pid, ppid);
	}
	return table;
};

/** Every process as `pid → ppid`; throws when the table cannot be read. */
export const processTable = () =>
	process.platform === "linux" ? procTable() : psTable();

/** `parent → [children]` of `table` (`pid → ppid`). */
const childrenOf = (table) => {
	const children = new Map();
	for (const [child, parent] of table) {
		children.set(parent, [...(children.get(parent) ?? []), child]);
	}
	return children;
};

/** The descendants of `pid` in `table` (`pid → ppid`), nearest first. */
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
export const signalAll = (pids, signal) => {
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

/** `pid` and its descendants, as a Set; throws when the table cannot be read. */
const treeOf = (pid, table) => new Set([pid, ...descendantsOf(pid, table())]);

/** Sends `signal` to `pid` and its descendants; returns them (empty when the table
    cannot be read, `pid` alone then signalled). */
export const forwardSignal = (pid, signal, { table = processTable } = {}) => {
	let tree;
	try {
		tree = treeOf(pid, table);
	} catch {
		tree = new Set([pid]);
	}
	signalAll(tree, signal);
	return tree;
};

/** Stops `pid` and its descendants: SIGTERM, a short grace, a second walk for any
    started meanwhile, then SIGKILL. `{ pid, status, error }`: status 0 when it worked,
    null with the reason when the table could not be read (`pid` itself is then still
    killed). */
export const stopTree = (
	pid,
	{ table = processTable, graceMs = GRACE_MS, sleep = sleepSync } = {},
) => {
	let tree;
	try {
		tree = treeOf(pid, table);
	} catch (error) {
		signalAll([pid], "SIGKILL");
		return { pid, status: null, error: error.message };
	}
	signalAll(tree, "SIGTERM");
	sleep(graceMs);
	let error = null;
	try {
		const now = table();
		for (const member of [...tree]) {
			for (const child of descendantsOf(member, now)) tree.add(child);
		}
	} catch (walkError) {
		error = walkError.message;
	}
	signalAll(tree, "SIGKILL");
	return { pid, status: error ? null : 0, error };
};
