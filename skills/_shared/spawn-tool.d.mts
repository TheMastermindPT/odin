// Types of spawn-tool.mjs, for src/ (allowJs is off).

import type { SpawnSyncOptions, SpawnSyncReturns } from "node:child_process";

/** error.code for an argument with a newline that would have to pass through cmd.exe. */
export declare const NEWLINE_THROUGH_CMD: "ECMDNEWLINE";
/** Windows only: the file cmd.exe would run for `bin`, or "" when there is none. */
export declare function resolveCommand(
	bin: string,
	options?: { env?: NodeJS.ProcessEnv; cwd?: string },
): string;
/** The file `bin` names on every OS (PATH lookup only), or "" when there is none. */
export declare function findCommand(
	bin: string,
	options?: { env?: NodeJS.ProcessEnv; cwd?: string },
): string;
/** A program, its arguments and spawn's `windowsVerbatimArguments`. */
export type Launch = {
	readonly file: string;
	readonly args: readonly string[];
	readonly verbatim: boolean;
	readonly error?: undefined;
};
/** How to start `bin`, or the error when it cannot be launched. */
export declare function toolLaunch(
	bin: string,
	args: readonly string[],
	options?: { env?: NodeJS.ProcessEnv; cwd?: string },
): Launch | { readonly error: NodeJS.ErrnoException };
/** Windows only: the launch of an .exe with a cmd.exe in between, so that it goes on
    when this process is killed. */
export declare function launchThroughCmd(
	file: string,
	args: readonly string[],
): Launch;
/** The stop of a timed call's process tree (taskkill on Windows, a process-table walk
    elsewhere) after a timeout or output over maxBuffer: `detail` null when it worked,
    else why not. */
export type KillTree = {
	readonly pid: number;
	readonly ok: boolean;
	readonly detail: string | null;
};
/** spawnSync for an external tool, never through a raw shell. */
export declare function spawnToolSync(
	bin: string,
	args: readonly string[],
	options: SpawnSyncOptions & { encoding: BufferEncoding },
): SpawnSyncReturns<string> & { readonly killTree?: KillTree };
