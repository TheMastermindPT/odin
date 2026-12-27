// process-tree.ts: a process and all that it started, as the system lists them now. One look
// starts one program and takes about a second, so ask it every few minutes at most. A
// process whose parent is gone is in no tree, for the system's own tree kill neither.
//
// Importable: treeAt, treeIn, Tree, Row.

import { spawnSync } from "node:child_process";
import { join } from "node:path";

/** A process of the list. */
export type Row = {
	readonly pid: number;
	readonly parent: number;
	/** The processor time it used (ms). */
	readonly cpu: number;
	/** Its command line; empty when the system does not say. */
	readonly command: string;
};

export type Tree = {
	/** Its processes, sorted. */
	readonly pids: readonly number[];
	/** The processor time that they used together (ms). */
	readonly cpu: number;
	/** Whether one of them is an `odin queue`, waiting or at work. */
	readonly hasQueue: boolean;
};

const WINDOWS_QUERY =
	"Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,KernelModeTime,UserModeTime,CommandLine | ForEach-Object { '{0} {1} {2} {3}' -f $_.ProcessId, $_.ParentProcessId, [math]::Floor(($_.KernelModeTime + $_.UserModeTime) / 10000), ($_.CommandLine -replace '\\s+', ' ') }";

const query = (): readonly [string, readonly string[]] =>
	process.platform === "win32"
		? [
				join(
					process.env.SystemRoot || "C:\\Windows",
					"System32/WindowsPowerShell/v1.0/powershell.exe",
				),
				["-NoProfile", "-NonInteractive", "-Command", WINDOWS_QUERY],
			]
		: ["/bin/ps", ["-A", "-ww", "-o", "pid=,ppid=,time=,args="]];

/** `[days-][hours:]minutes:seconds[.hundredths]` of ps, or a plain number of ms. */
const msOf = (time: string): number => {
	if (!time.includes(":")) return Number(time);
	const [clock = "", days = "0"] = time.split("-").reverse();
	const seconds = clock
		.split(":")
		.reduce((sum, part) => sum * 60 + Number(part), 0);
	return (Number(days) * 86_400 + seconds) * 1000;
};

/** The rows that a list prints, one a line. */
export const rowsIn = (text: string): readonly Row[] =>
	text.split("\n").flatMap((line) => {
		const found = /^\s*(\d+)\s+(\d+)\s+([\d:.-]+)\s*(.*?)\s*$/.exec(line);
		if (found === null) return [];
		const [, pid, parent, time = "", command = ""] = found;
		return [
			{ pid: Number(pid), parent: Number(parent), cpu: msOf(time), command },
		];
	});

// The program itself, not a shell that will call it: `node .../bin/odin queue ...`.
const QUEUE =
	/^"?(?:[^"]*[\\/])?node(?:\.exe)?"?\s.*?[\\/]odin(?:\.[cm]?js)?"?\s+"?queue\b/i;

/** The tree of `pid` in `rows`; null when it is not there. */
export const treeIn = (rows: readonly Row[], pid: number): Tree | null => {
	const root = rows.find((row) => row.pid === pid);
	if (root === undefined) return null;
	const found = new Map([[pid, root]]);
	// A pid is used again, so a parent may be a process that is younger than its "child":
	// the map keeps such a circle from going on for ever.
	for (const parent of found.values())
		for (const row of rows)
			if (row.parent === parent.pid && !found.has(row.pid))
				found.set(row.pid, row);
	const all = [...found.values()];
	return {
		pids: all.map((row) => row.pid).sort((a, b) => a - b),
		cpu: all.reduce((sum, row) => sum + row.cpu, 0),
		hasQueue: all.some(({ command }) => QUEUE.test(command)),
	};
};

/** The tree of the process `pid` now; null when the system does not say. */
export const treeAt = (pid: number): Tree | null => {
	const [file, args] = query();
	const { status, stdout } = spawnSync(file, args, {
		encoding: "utf-8",
		env: { ...process.env, LC_ALL: "C" },
		maxBuffer: 64 * 1024 * 1024,
		timeout: 30_000,
		windowsHide: true,
	});
	return status === 0 ? treeIn(rowsIn(stdout), pid) : null;
};
